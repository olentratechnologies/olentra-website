//! What `list_followups` and `list_assignment_submissions` share: reading the staff API's lists
//! that have no pages of their own.
//!
//! Seven reads answer with every row at once (`offer.extendable`, `offer.expiredNotices`,
//! `onboarding.pending`, `onboarding.reviewQueue`, `handbook.tracking`,
//! `application.unprocessed`, `publicAssignment.submissions`). The staff API cuts such a list
//! when a call carries a `slice`: at most 100 rows from an offset, with the number of rows the
//! whole list holds beside them. Everything else in the reply (its counts, its totals) still
//! covers the whole list.
//!
//! Two ways of reading follow from that:
//!
//! - [`page_call`] and [`cut`]: one page, cut by the staff API. For a list that is shown as it
//!   is: one read, whatever the page.
//! - [`first_slice`] and [`scanned`]: the list from its start, 100 rows at a time and at most
//!   [`SCAN_ROWS`] of them, for a list that has to be filtered or sorted here because the staff
//!   API cannot. A list longer than that is checked in part, and [`Scanned::complete`] says so:
//!   the tool then tells the caller, and never passes the part off as the whole.
//!
//! A reply to a call with a slice must carry its rows and the slice it was cut at. One that
//! does not is a reply this server does not understand, never an empty page.

use serde::de::DeserializeOwned;

use super::common::ToolError;
use crate::{
    ctx::Ctx,
    scrub::{self, Scrub},
    shape::{keep, shown},
    staff_api::{BatchReplies, Call, Reply, StaffApiError},
};

/// The most rows the staff API cuts in one slice (`maxSlice`).
pub(crate) const SLICE_ROWS: u64 = 100;
/// How many slices of a list are read at most to filter or sort it here.
pub(crate) const SCAN_SLICES: u64 = 5;
/// The most rows of a list that are read to filter or sort it here.
pub(crate) const SCAN_ROWS: u64 = SLICE_ROWS * SCAN_SLICES;

/// A reply that holds a list of rows, as each of the seven reads does under `items`.
pub(crate) trait Listed: DeserializeOwned {
    type Row;

    /// Takes the rows out of the reply. `None`: the reply has no list of rows.
    fn take_rows(&mut self) -> Option<Vec<Self::Row>>;
}

/// A reply the tool cannot do anything with.
fn unreadable() -> StaffApiError {
    StaffApiError::Unreadable { status: 200 }
}

/// The call for page `page` (from 1) of `page_size` rows, and the offset that page starts at.
pub(crate) fn page_call(call: Call, page: u64, page_size: u64) -> (Call, u64) {
    let offset = page.saturating_sub(1).saturating_mul(page_size);
    (call.slice(offset, page_size), offset)
}

/// One slice of a list, as the staff API cut it.
pub(crate) struct Cut<T: Listed> {
    /// The reply without its rows: the numbers that stand beside them, which cover the whole
    /// list.
    pub reply: T,
    pub rows: Vec<T::Row>,
    /// How many rows the whole list holds.
    pub total: u64,
}

/// Reads the reply to a call that asked for `limit` rows from `offset`.
///
/// The reply has to say where it was cut, and that has to be where it was asked to be cut:
/// rows from somewhere else would be shown as the page that was asked for. More rows than were
/// asked for are not taken either.
pub(crate) fn cut<T: Listed>(
    reply: Reply<T>,
    offset: u64,
    limit: u64,
) -> Result<Cut<T>, StaffApiError> {
    let Reply { mut data, slice } = reply;
    let mut rows = data.take_rows().ok_or_else(unreadable)?;
    let slice = slice
        .filter(|slice| slice.offset == offset)
        .ok_or_else(unreadable)?;
    rows.truncate(usize::try_from(limit).unwrap_or(usize::MAX));
    Ok(Cut {
        reply: data,
        rows,
        total: slice.total,
    })
}

/// A list read from its start to filter or sort it here.
pub(crate) struct Scanned<T: Listed> {
    /// The first reply without its rows: the numbers that cover the whole list.
    pub reply: T,
    /// The rows that were read, in the staff API's order.
    pub rows: Vec<T::Row>,
    /// How many rows were read.
    pub checked: u64,
    /// How many rows the list holds.
    pub in_list: u64,
    /// `false` when the list holds more rows than are ever read: what was found is then only
    /// what the first [`SCAN_ROWS`] rows hold.
    pub complete: bool,
}

/// The first read of a scan: `call` with the first slice.
pub(crate) fn first_slice(call: &Call) -> Call {
    call.clone().slice(0, SLICE_ROWS)
}

/// Reads the rest of a list whose first slice (see [`first_slice`]) was answered with `first`:
/// the other slices in one batch, up to [`SCAN_SLICES`] in all.
///
/// A slice that cannot be read fails the whole scan: part of a list is never passed off as all
/// of it without saying so.
pub(crate) async fn scanned<T: Listed>(
    ctx: &Ctx,
    call: &Call,
    first: Reply<T>,
) -> Result<Scanned<T>, StaffApiError> {
    let Cut {
        reply,
        mut rows,
        total,
    } = cut(first, 0, SLICE_ROWS)?;
    let slices = total.div_ceil(SLICE_ROWS).min(SCAN_SLICES);
    if slices > 1 {
        let offsets: Vec<u64> = (1..slices).map(|slice| slice * SLICE_ROWS).collect();
        let calls: Vec<Call> = offsets
            .iter()
            .map(|offset| call.clone().slice(*offset, SLICE_ROWS))
            .collect();
        let mut sent = calls.clone().into_iter();
        let mut replies = ctx.batch(calls).await?;
        for offset in offsets {
            let more = taken_whole::<T>(ctx, &mut replies, &mut sent).await?;
            rows.extend(cut(more, offset, SLICE_ROWS)?.rows);
        }
    }
    Ok(Scanned {
        reply,
        checked: u64::try_from(rows.len()).unwrap_or(u64::MAX),
        rows,
        in_list: total,
        complete: total <= SCAN_ROWS,
    })
}

/// The next reply of a batch with the slice it was cut at. (`common::taken` passes on the data
/// alone.) Like it, a read the batch had no room for is asked for again on its own, once.
pub(crate) async fn taken_whole<T: DeserializeOwned>(
    ctx: &Ctx,
    replies: &mut BatchReplies,
    sent: &mut impl Iterator<Item = Call>,
) -> Result<Reply<T>, StaffApiError> {
    let call = sent.next();
    match (replies.take::<T>(), call) {
        (Err(failure), Some(call)) if failure.code() == "RESPONSE_TOO_LARGE" => {
            ctx.call::<T>(call).await
        }
        (reply, _) => reply,
    }
}

/// The failure of a list read as a tool error. One that says the list is too large to be sent
/// also says how the caller can ask for less.
pub(crate) fn list_failure(failure: StaffApiError, narrow_by: &str) -> ToolError {
    let too_large = failure.code() == "RESPONSE_TOO_LARGE";
    let error = ToolError::from(failure);
    if too_large {
        error.and(narrow_by)
    } else {
        error
    }
}

/// An id argument of a kind that has a prefix of its own but is not one of `common::IdKind`: a
/// handbook (`HBK-`), a public assignment (`PA-`). Empty text counts as not given. `where_from`
/// says where the caller finds such an id.
pub(crate) fn prefixed_id_arg(
    name: &str,
    value: Option<String>,
    prefix: &str,
    noun: &str,
    where_from: &str,
) -> Result<Option<String>, ToolError> {
    let Some(value) = value else {
        return Ok(None);
    };
    let id = value.trim();
    if id.is_empty() {
        return Ok(None);
    }
    if id.starts_with(prefix) && id.len() > prefix.len() && scrub::looks_like_an_id(id) {
        Ok(Some(id.to_owned()))
    } else {
        Err(ToolError::invalid(format!(
            "{name} must be {noun}: \"{prefix}\" followed by letters, digits and dashes. \
             {where_from}"
        )))
    }
}

keep! {
    /// How the latest email of one kind to a person went: `queued`, `retrying`, `sent`,
    /// `failed` or `skipped`, and when. What the mail server said about a failure is not read:
    /// it is free text that can name the recipient.
    pub(crate) struct Delivery {
        pub status: String,
        pub at: String,
    }
}

shown! {
    /// One email to a person: how it went and when.
    pub(crate) struct EmailShown {
        pub status: String,
        pub at: String,
    }
}

/// A delivery as an answer shows it. `None` when the read told of no such email.
pub(crate) fn shown_email(delivery: Option<Delivery>, scrub: Scrub) -> Option<EmailShown> {
    let delivery = delivery?;
    let status = super::common::text_field(delivery.status, 20, scrub);
    let at = super::common::text_field(delivery.at, 40, scrub);
    (status.is_some() || at.is_some()).then_some(EmailShown { status, at })
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::unwrap_used,
        clippy::expect_used,
        clippy::panic,
        clippy::indexing_slicing
    )]

    use serde_json::json;

    use super::*;
    use crate::staff_api::Slice;

    keep! {
        struct List {
            total: u64,
            items: Vec<Row>,
        }
    }
    keep! {
        struct Row {
            name: String,
        }
    }
    impl Listed for List {
        type Row = Row;

        fn take_rows(&mut self) -> Option<Vec<Row>> {
            self.items.take()
        }
    }

    fn reply(data: serde_json::Value, slice: Option<(u64, u64, u64)>) -> Reply<List> {
        Reply {
            data: serde_json::from_value(data).unwrap(),
            slice: slice.map(|(offset, limit, total)| Slice {
                offset,
                limit,
                total,
            }),
        }
    }

    #[test]
    fn a_page_is_asked_for_by_its_offset() {
        let sent = |call: Call| serde_json::to_value(call).unwrap();
        let (call, offset) = page_call(Call::new("offer.extendable"), 1, 25);
        assert_eq!(offset, 0);
        assert_eq!(
            sent(call),
            json!({ "method": "offer.extendable", "slice": { "offset": 0, "limit": 25 } })
        );
        let (call, offset) = page_call(Call::new("offer.extendable").param("batch", "B"), 4, 50);
        assert_eq!(offset, 150);
        assert_eq!(
            sent(call),
            json!({
                "method": "offer.extendable",
                "params": { "batch": "B" },
                "slice": { "offset": 150, "limit": 50 }
            })
        );
        // The last page there can be: nothing overflows.
        let (_, offset) = page_call(Call::new("offer.extendable"), u64::MAX, 50);
        assert_eq!(offset, u64::MAX);
        assert_eq!(
            sent(first_slice(
                &Call::new("handbook.tracking").param("id", "HBK-1")
            )),
            json!({
                "method": "handbook.tracking",
                "params": { "id": "HBK-1" },
                "slice": { "offset": 0, "limit": 100 }
            })
        );
    }

    #[test]
    fn a_slice_is_read_with_its_rows_and_the_size_of_the_whole_list() {
        let read = cut(
            reply(
                json!({ "total": 7, "items": [{ "name": "a" }, { "name": "b" }] }),
                Some((25, 25, 27)),
            ),
            25,
            25,
        )
        .unwrap_or_else(|_| panic!("a slice as it was asked for"));
        assert_eq!(read.rows.len(), 2);
        assert_eq!(read.rows[1].name.as_deref(), Some("b"));
        assert_eq!(read.total, 27, "the slice's own count of the list");
        assert_eq!(read.reply.total, Some(7));
        assert!(read.reply.items.is_none(), "the rows were taken out");

        // An empty page is an answer.
        let empty = cut(reply(json!({ "items": [] }), Some((50, 25, 27))), 50, 25);
        assert!(empty.is_ok_and(|read| read.rows.is_empty() && read.total == 27));
    }

    #[test]
    fn a_reply_that_is_not_the_slice_that_was_asked_for_is_not_understood() {
        let unreadable = |read: Result<Cut<List>, StaffApiError>| {
            matches!(read, Err(StaffApiError::Unreadable { status: 200 }))
        };
        // No rows, no slice block, or a slice from somewhere else.
        assert!(unreadable(cut(
            reply(json!({ "total": 3 }), Some((0, 25, 3))),
            0,
            25
        )));
        assert!(unreadable(cut(
            reply(json!({ "items": "none" }), Some((0, 25, 3))),
            0,
            25
        )));
        assert!(unreadable(cut(
            reply(json!({ "items": [{ "name": "a" }] }), None),
            0,
            25
        )));
        assert!(unreadable(cut(
            reply(json!({ "items": [{ "name": "a" }] }), Some((0, 25, 3))),
            25,
            25
        )));
        // More rows than were asked for: only as many as a page holds are taken.
        let rows: Vec<_> = (0..40)
            .map(|number| json!({ "name": format!("{number}") }))
            .collect();
        let read = cut(reply(json!({ "items": rows }), Some((0, 25, 40))), 0, 25);
        assert!(read.is_ok_and(|read| read.rows.len() == 25));
    }

    #[test]
    fn an_id_with_a_prefix_of_its_own_is_checked_by_it() {
        let check = |value: &str| {
            prefixed_id_arg(
                "handbook_id",
                Some(value.to_owned()),
                "HBK-",
                "a handbook id",
                "Leave it out to see the handbooks.",
            )
        };
        assert_eq!(
            check(" HBK-0b1e2f3a-4567-4901-a345-678901234567 "),
            Ok(Some("HBK-0b1e2f3a-4567-4901-a345-678901234567".to_owned()))
        );
        assert_eq!(check("  "), Ok(None));
        assert_eq!(
            prefixed_id_arg("handbook_id", None, "HBK-", "a handbook id", ""),
            Ok(None)
        );
        for wrong in [
            "HBK-",
            "OL-0b1e2f3a-4567-4901-a345-678901234567",
            "Intern handbook",
            "hbk-1",
            "HBK-1 2",
            "HBK-1/../2",
        ] {
            assert_eq!(
                check(wrong).unwrap_err().text(),
                "INVALID_REQUEST: handbook_id must be a handbook id: \"HBK-\" followed by \
                 letters, digits and dashes. Leave it out to see the handbooks.",
                "{wrong:?}"
            );
        }
    }

    #[test]
    fn a_failure_of_a_list_says_how_to_ask_for_less_only_when_that_helps() {
        let too_large = StaffApiError::Refused {
            status: 413,
            code: "RESPONSE_TOO_LARGE".to_owned(),
            message: "The result is too large.".to_owned(),
        };
        assert_eq!(
            list_failure(too_large, "Narrow the list with batch.").text(),
            "RESPONSE_TOO_LARGE: The result is too large. Narrow the list with batch."
        );
        assert!(
            list_failure(StaffApiError::Timeout, "Narrow the list with batch.")
                .text()
                .starts_with("UPSTREAM_TIMEOUT: ")
        );
        assert!(
            !list_failure(StaffApiError::Timeout, "Narrow the list with batch.")
                .text()
                .contains("Narrow")
        );
    }

    #[test]
    fn an_email_is_shown_by_how_it_went_and_when() {
        let scrub = Scrub::masking_phones();
        let delivery: Delivery = serde_json::from_value(json!({
            "status": "failed",
            "queuedAt": "2026-12-20T05:00:00.000Z",
            "at": "2026-12-20T05:00:04.000Z",
            "error": "CANARY-delivery-error"
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(shown_email(Some(delivery), scrub)).unwrap(),
            json!({ "status": "failed", "at": "2026-12-20T05:00:04.000Z" })
        );
        assert!(shown_email(None, scrub).is_none());
        // An object that says nothing is not an email that was sent.
        let empty: Delivery = serde_json::from_value(json!({ "status": "", "at": 7 })).unwrap();
        assert!(shown_email(Some(empty), scrub).is_none());
    }
}
