//! The scrub step and the tripwire: what happens to every text a tool keeps, after shaping.
//!
//! A keep-list decides by field name, but much of what staff and interns type is free text and
//! free links: a bio, a note, a project link, a check-in. A meeting link, a Slack invite or a
//! phone number can sit in any of them. So every string of an answer goes through [`Scrub`]:
//!
//! 1. A link to a meeting or invite service, and any link that carries a secret in its query
//!    (`sig=`, `token=`, `pwd=`, `key=`), becomes [`LINK_REMOVED`]. So does a link that holds
//!    one of those inside it with percent escapes, the way mail programs and search engines
//!    wrap links (`...?url=https%3A%2F%2Fzoom.us%2Fj%2F...`).
//! 2. A meeting id, a passcode or a password written out behind its label
//!    (`Meeting ID: 987 6543 2101, Passcode: 482913`) becomes [`ACCESS_REMOVED`].
//! 3. A phone number becomes [`PHONE_REMOVED`]. Three shapes count as one: an international
//!    number (`+` or `00` and 8 to 15 digits), an Indian mobile number (ten digits starting
//!    with 6 to 9, alone or behind `+91`, `91` or `0`), and a number with its area code in
//!    brackets. Amounts, ranges, years, dates, ids and certificate numbers are left alone.
//! 4. The text is cut to the length its field allows ([`Scrub::text_cut`]).
//!
//! Tools do not have to remember this for every field: `common::Answer::finish` runs
//! [`Scrub::value`] over the whole answer, always with phone numbers masked. Call
//! [`Scrub::text_cut`] yourself only where a field gets its own length.
//!
//! Three kinds of field are not free text, and each has a shaper of its own:
//!
//! - An id ([`Scrub::id`], under a key that ends in `_id`): its digits are not a phone number.
//! - An email address ([`Scrub::email`], under the key `email` or `to`): one whole address is
//!   passed on as it is, also when its mailbox is a number or its domain is a meeting service.
//! - A link the person gave ([`Scrub::link_cut`]): when it is removed, the site it was on is
//!   still named, as in `[link removed: files.example.com]`.
//!
//! The one phone number an answer may show, the contact detail of the one person a caller
//! asked about, does not come through here at all: see `common::Answer::contact_phone`.
//!
//! Then [`tripwire`] walks the final JSON. A key that names something which must never leave
//! (the staff API's own list, [`NEVER_NAMES`], and the ways such fields are usually named), or
//! a string that still holds a link of a removed kind, fails the whole call. The tripwire
//! should never fire: it is there for the day a change elsewhere lets something through.

use std::{
    borrow::Cow,
    ops::{Range, RangeInclusive},
};

use serde_json::Value;

use crate::shape;

/// What a removed link becomes.
pub const LINK_REMOVED: &str = "[link removed]";
/// What a masked phone number becomes.
pub const PHONE_REMOVED: &str = "[phone removed]";
/// What a meeting id, a passcode or a password typed into a text becomes.
pub const ACCESS_REMOVED: &str = "[access detail removed]";

/// No string in an answer is longer than this, whatever its field. A field with a sensible
/// length of its own is cut earlier with [`Scrub::text_cut`]; this only bounds what was forgotten.
pub const LONGEST_TEXT_CHARS: usize = 6_000;

/// Meeting and invite services. A link to one of these hosts, or to any subdomain of it, is
/// removed: it lets whoever holds it into a meeting or a workspace.
///
/// `zoom.com` and `zoomgov.com` are here beside `zoom.us` because Zoom serves all three, and
/// `telegram.me` beside `t.me`.
pub const LINK_HOSTS: [&str; 12] = [
    "zoom.us",
    "zoom.com",
    "zoomgov.com",
    "meet.google.com",
    "teams.microsoft.com",
    "teams.live.com",
    "webex.com",
    "join.slack.com",
    "chat.whatsapp.com",
    "discord.gg",
    "t.me",
    "telegram.me",
];

/// Sites where only one path is an invite or a meeting: the host and how that path starts. The
/// last one is an invite written on a workspace's own address
/// (`example.slack.com/join/shared_invite/...`).
pub const LINK_PLACES: [&str; 4] = [
    "discord.com/invite",
    "discordapp.com/invite",
    "g.co/meet",
    "slack.com/join/shared_invite",
];

/// A link whose query has a parameter with one of these names is removed: it is a signed link,
/// a sign-in link or a personal invite. A name also counts when one of these is its last word
/// (`access_token`, `api-key`, `X-Amz-Signature`, `apiKey`). A name that only ends in the same
/// letters does not: `rlkey` and `resourcekey` are how Dropbox and Google Drive write an
/// ordinary share link, and such links stay whole.
pub const SECRET_PARAMS: [&str; 18] = [
    "sig",
    "signature",
    "token",
    "pwd",
    "password",
    "passwd",
    "passcode",
    "secret",
    "key",
    "invite",
    "apikey",
    "accesskey",
    "secretkey",
    "authkey",
    "accesstoken",
    "authtoken",
    "idtoken",
    "refreshtoken",
];

/// Names the staff API removes from every reply at any depth (`NEVER_KEYS` in
/// `backend/realtime-server/src/modules/staff-access/redact.ts`). No tool may bring one back,
/// under this spelling or as snake_case.
pub const NEVER_NAMES: [&str; 22] = [
    "ip",
    "ipAddress",
    "userAgent",
    "typedName",
    "resumeAttachmentId",
    "attachmentId",
    "fileId",
    "coverImageId",
    "zoomMeetingId",
    "joinUrl",
    "startUrl",
    "hostEmail",
    "meetingUrl",
    "inviteLink",
    "tokenHash",
    "claimHash",
    "passwordHash",
    "sessionVersion",
    "signedFrom",
    "accountId",
    "reviewerAccountId",
    "actorId",
];

/// How a text is scrubbed. Copy it freely; it is one flag.
///
/// A tool only ever uses [`Scrub::masking_phones`]. There is no way for a tool to switch the
/// phone mask off: the answer writer masks every text again, whatever a tool did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Scrub {
    keep_phones: bool,
}

impl Scrub {
    /// What every tool uses: links and access details removed, phone numbers masked.
    pub const fn masking_phones() -> Self {
        Self { keep_phones: false }
    }

    /// Links and access details removed, numbers left as they are. Only this crate uses it, in
    /// two places: for the one contact phone number an answer may show, and for an id, whose
    /// digits are not a phone number.
    pub(crate) const fn links_only() -> Self {
        Self { keep_phones: true }
    }

    /// `text` without links of a removed kind, without access details and without phone
    /// numbers. Scrubbing a text twice changes nothing more, and what comes out never holds a
    /// link that [`tripwire`] would stop.
    ///
    /// The three steps run one after another, and then again until none of them finds
    /// anything. Nearly every text needs one pass. A second finds what the first brought to
    /// light: a meeting's number glued to the front of an invite link hides the link, which is
    /// only read as one when the number is gone.
    pub fn text<'a>(self, text: &'a str) -> Cow<'a, str> {
        let Cow::Owned(mut cleaned) = self.pass(text) else {
            return Cow::Borrowed(text);
        };
        for _ in 1..SCRUB_ROUNDS {
            let again = match self.pass(&cleaned) {
                Cow::Borrowed(_) => None,
                Cow::Owned(again) => Some(again),
            };
            match again {
                Some(again) => cleaned = again,
                None => break,
            }
        }
        Cow::Owned(cleaned)
    }

    /// One pass of the three steps: links, access details, phone numbers.
    fn pass(self, text: &str) -> Cow<'_, str> {
        let cleaned = and_then(remove_links(text), remove_access_details);
        if self.keep_phones {
            cleaned
        } else {
            and_then(cleaned, mask_phones)
        }
    }

    /// Scrubs `text`, then cuts it to `max_chars`. In this order, so that a cut can never leave
    /// half a link or half a phone number at the end.
    ///
    /// What was cut is then looked at once more: a cut can end a text right behind something
    /// that only now reads as the name of a meeting service ("Dr. T.Mehta" cut to
    /// "Dr. T.Me… [cut]"). So the result is a text that the scrub would leave as it is, and
    /// that the tripwire lets through. It can be a few characters longer than `max_chars` and
    /// the mark for that reason.
    pub fn text_cut(self, text: &str, max_chars: usize) -> String {
        let scrubbed = self.text(text);
        match shape::cut(&scrubbed, max_chars) {
            Cow::Owned(cut) => self.text(&cut).into_owned(),
            Cow::Borrowed(_) => scrubbed.into_owned(),
        }
    }

    /// For a field that holds an id (an application, a role, a project): an id is not a phone
    /// number, however many digits it has, so it is passed on as it is. Anything in that field
    /// that is not shaped like an id is scrubbed and cut like any other text.
    pub fn id(self, id: &str) -> String {
        if looks_like_an_id(id) {
            id.to_owned()
        } else {
            self.text_cut(id, 120)
        }
    }

    /// For a field that holds one email address: an address is one unit, so one whole address
    /// is passed on as it is, also when its mailbox is a number (`9876543210@example.com`) or
    /// its domain is a meeting service (`not-a-real-mailbox@zoom.us`). Anything else in that field is
    /// scrubbed and cut like any other text. Put it under the key `email` or `to`.
    pub fn email(self, address: &str, max_chars: usize) -> String {
        if is_one_address(address) {
            address.to_owned()
        } else {
            self.text_cut(address, max_chars)
        }
    }

    /// For a field that holds one link the person gave (a profile link, a hand-in). It is
    /// scrubbed like any text, with one difference: when the whole value is a link of a removed
    /// kind, the answer still says which site it was on, `[link removed: files.example.com]`,
    /// so that staff know where to look. A meeting or invite service is not named.
    pub fn link_cut(self, link: &str, max_chars: usize) -> String {
        let whole = link.trim();
        let one_piece = !whole.is_empty() && !whole.chars().any(ends_a_link);
        if !(one_piece && holds_removed_link(whole)) {
            return self.text_cut(link, max_chars);
        }
        match host_of(whole) {
            Some(host) if !holds_removed_link(&host) => {
                let marker = LINK_REMOVED.trim_end_matches(']');
                format!("{marker}: {host}]")
            }
            _ => LINK_REMOVED.to_owned(),
        }
    }

    /// Scrubs every string in `value`, at any depth, and cuts each to [`LONGEST_TEXT_CHARS`].
    /// Keys are scrubbed too, in case a tool used data as a key.
    ///
    /// Two kinds of string keep their shape, by the key they stand under (see [`Holds`]): an id
    /// keeps its digits, and one whole email address is left as it is.
    pub fn value(self, value: &mut Value) {
        self.walk(value, Holds::Text);
    }

    fn walk(self, value: &mut Value, holds: Holds) {
        match value {
            Value::String(text) => {
                if holds == Holds::Email && is_one_address(text) {
                    return;
                }
                let scrub = if holds == Holds::Id && looks_like_an_id(text) {
                    Self::links_only()
                } else {
                    self
                };
                // A text that has to be cut here is looked at once more, like any text that is
                // cut: see `text_cut`.
                let scrubbed = scrub.text(text);
                let cut = match shape::cut(&scrubbed, LONGEST_TEXT_CHARS) {
                    Cow::Owned(cut) => Some(scrub.text(&cut).into_owned()),
                    Cow::Borrowed(_) => None,
                };
                let changed = cut.or(match scrubbed {
                    Cow::Owned(changed) => Some(changed),
                    Cow::Borrowed(_) => None,
                });
                if let Some(changed) = changed {
                    *text = changed;
                }
            }
            Value::Array(items) => {
                for item in items {
                    self.walk(item, holds);
                }
            }
            Value::Object(object) => {
                let renamed = object.keys().any(|key| self.text(key) != *key);
                if renamed {
                    let entries = std::mem::take(object);
                    for (key, inner) in entries {
                        object.insert(self.text(&key).into_owned(), inner);
                    }
                }
                for (key, inner) in object.iter_mut() {
                    self.walk(inner, Holds::under(key));
                }
            }
            Value::Null | Value::Bool(_) | Value::Number(_) => {}
        }
    }
}

/// How often a text is gone over at most. Every pass that finds something takes a link, a
/// label's value or eight digits out of the text and puts nothing of the kind back, so this is
/// far more than any text needs.
const SCRUB_ROUNDS: usize = 8;

/// The next step of a scrub: `text` itself when the step changes nothing.
fn and_then<'a>(text: Cow<'a, str>, step: fn(&str) -> Cow<'_, str>) -> Cow<'a, str> {
    match step(&text) {
        Cow::Borrowed(_) => text,
        Cow::Owned(changed) => Cow::Owned(changed),
    }
}

/// What the key a string stands under says about it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Holds {
    /// Free text, as far as anyone can tell.
    Text,
    /// An id, or a list of ids: `id`, `application_id`, `team_ids`.
    Id,
    /// An email address: `email`, `reviewer_email`, and `to` (who an email went to).
    Email,
}

impl Holds {
    /// What a string under `key` holds.
    pub fn under(key: &str) -> Self {
        if is_id_key(key) {
            Self::Id
        } else if is_email_key(key) {
            Self::Email
        } else {
            Self::Text
        }
    }

    /// Whether `text` under such a key is one thing that must stay whole: an id, or an email
    /// address. Half of either is neither, so nothing may cut it.
    pub fn one_unit(self, text: &str) -> bool {
        match self {
            Self::Text => false,
            Self::Id => looks_like_an_id(text),
            Self::Email => is_one_address(text),
        }
    }
}

/// Whether a key names an id or a list of ids: `id`, `application_id`, `team_ids`.
pub fn is_id_key(key: &str) -> bool {
    key == "id" || key.ends_with("_id") || key.ends_with("_ids")
}

/// The shape the staff API itself accepts for any id: 1 to 120 letters, digits, `-` or `_`.
pub fn looks_like_an_id(text: &str) -> bool {
    (1..=120).contains(&text.len())
        && text
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// Whether a key names an email address: `email`, `reviewer_email`, and `to`.
pub fn is_email_key(key: &str) -> bool {
    key == "email" || key == "to" || key.ends_with("_email")
}

/// Whether `text` is one whole email address of the plain shape nearly every address has: a
/// mailbox of letters, digits and `. _ + -`, an `@`, and a domain of two or more labels of
/// letters, digits and hyphens that ends in letters. Nothing else may be in the text.
///
/// The shape is strict on purpose. Such a text cannot hold a link, a query or a percent
/// escape, so it is safe to pass on without scrubbing it.
pub fn is_one_address(text: &str) -> bool {
    let Some((mailbox, domain)) = text.split_once('@') else {
        return false;
    };
    let mailbox_fits = (1..=64).contains(&mailbox.len())
        && mailbox
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'+' | b'-'));
    let label_fits = |label: &str| {
        (1..=63).contains(&label.len())
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    };
    let ends_in_letters = domain
        .rsplit('.')
        .next()
        .is_some_and(|last| last.len() >= 2 && last.bytes().all(|byte| byte.is_ascii_alphabetic()));
    text.len() <= 254
        && mailbox_fits
        && domain.contains('.')
        && domain.split('.').all(label_fits)
        && ends_in_letters
}

// ---------------------------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------------------------

/// How many layers of percent escapes are read when a link is looked for inside a link. A mail
/// gateway wraps a link once; a link that was wrapped twice is written `%253A`.
const PERCENT_LAYERS: usize = 3;

/// Whether `text` holds a link of a kind that is removed: one that names a meeting or invite
/// place, or one with a secret in its query. The text is looked at as it is written, and as it
/// reads with its percent escapes taken away, since a link inside a link is written that way.
/// [`Scrub::text`] removes exactly the links for which this is true, and [`tripwire`] uses it
/// to check that none is left.
pub fn holds_removed_link(text: &str) -> bool {
    if names_or_carries(text) {
        return true;
    }
    let mut layer = percent_decoded(text);
    for _ in 0..PERCENT_LAYERS {
        let Some(decoded) = layer else {
            return false;
        };
        if names_or_carries(&decoded) {
            return true;
        }
        layer = percent_decoded(&decoded);
    }
    false
}

fn names_or_carries(text: &str) -> bool {
    names_link_place(text) || carries_secret_param(text)
}

/// `text` with its percent escapes read (`%2F` as `/`). `None` when it has none, which is
/// nearly always.
fn percent_decoded(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let hex = |at: usize| {
        bytes
            .get(at)
            .and_then(|byte| char::from(*byte).to_digit(16))
            .and_then(|value| u8::try_from(value).ok())
    };
    let mut decoded: Option<Vec<u8>> = None;
    let mut at = 0;
    while let Some(&byte) = bytes.get(at) {
        let escaped = match (byte, hex(at + 1), hex(at + 2)) {
            (b'%', Some(high), Some(low)) => Some(high * 16 + low),
            _ => None,
        };
        match escaped {
            Some(read) => {
                decoded
                    .get_or_insert_with(|| bytes.get(..at).unwrap_or_default().to_vec())
                    .push(read);
                at += 3;
            }
            None => {
                if let Some(decoded) = &mut decoded {
                    decoded.push(byte);
                }
                at += 1;
            }
        }
    }
    decoded.map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
}

/// Characters that end a link inside running text. Everything between two of them is looked at
/// as one piece, so a link is removed whole, with its path and query. The ellipsis is one of
/// them: it is how a text that was cut ends (`shape::CUT_MARKER`), and the mark stays.
fn ends_a_link(character: char) -> bool {
    character.is_whitespace()
        || matches!(
            character,
            '<' | '>'
                | '"'
                | '\''
                | '`'
                | '('
                | ')'
                | '['
                | ']'
                | '{'
                | '}'
                | '|'
                | '\\'
                | '^'
                | '…'
        )
}

fn remove_links(text: &str) -> Cow<'_, str> {
    // Nearly every text has no such link, and this one look settles it. Only a text that has
    // one is taken apart to find where it starts and ends.
    if !holds_removed_link(text) {
        return Cow::Borrowed(text);
    }
    let mut cleaned: Option<String> = None;
    let mut copied_to = 0;
    let mut piece_start = None;
    let ends = text
        .char_indices()
        .map(|(at, character)| (at, Some(character)))
        .chain(std::iter::once((text.len(), None)));
    for (at, character) in ends {
        let boundary = character.is_none_or(ends_a_link);
        match (piece_start, boundary) {
            (None, false) => piece_start = Some(at),
            (Some(start), true) => {
                piece_start = None;
                let piece = text.get(start..at).unwrap_or_default();
                if holds_removed_link(piece) {
                    let cleaned = cleaned.get_or_insert_with(|| String::with_capacity(text.len()));
                    cleaned.push_str(text.get(copied_to..start).unwrap_or_default());
                    cleaned.push_str(LINK_REMOVED);
                    copied_to = at;
                }
            }
            _ => {}
        }
    }
    match cleaned {
        None => Cow::Borrowed(text),
        Some(mut cleaned) => {
            cleaned.push_str(text.get(copied_to..).unwrap_or_default());
            Cow::Owned(cleaned)
        }
    }
}

/// Whether one of [`LINK_HOSTS`] or [`LINK_PLACES`] appears in `text` as the name of a place:
/// at the start or after a character that cannot be part of a longer name (so
/// `us02web.zoom.us`, `//zoom.us/j/1` and `example.slack.com/join/shared_invite/x` match,
/// `notzoom.us` and `about.me` do not), and not followed by more of a name (so
/// `zoom.us.example.org` and `discord.com/invited` do not match).
fn names_link_place(text: &str) -> bool {
    if !text.contains('.') {
        return false;
    }
    let lowered = text.to_ascii_lowercase();
    let bytes = lowered.as_bytes();
    let part_of_a_name = |byte: u8| byte.is_ascii_alphanumeric() || byte == b'-';
    LINK_HOSTS.iter().chain(&LINK_PLACES).any(|place| {
        lowered.match_indices(place).any(|(start, _)| {
            let before = start.checked_sub(1).and_then(|at| bytes.get(at)).copied();
            let end = start + place.len();
            let after = bytes.get(end).copied();
            let after_that = bytes.get(end + 1).copied();
            let starts_clean = before.is_none_or(|byte| !part_of_a_name(byte));
            let ends_clean = match after {
                None => true,
                // A dot ends a sentence unless a name goes on behind it.
                Some(b'.') => !after_that.is_some_and(part_of_a_name),
                Some(byte) => !part_of_a_name(byte),
            };
            starts_clean && ends_clean
        })
    })
}

/// Whether `text` has a query parameter (after `?`, `&`, `;` or `#`) that is named for a
/// secret: see [`SECRET_PARAMS`].
fn carries_secret_param(text: &str) -> bool {
    let bytes = text.as_bytes();
    let part_of_a_name =
        |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.');
    text.match_indices('=').any(|(equals, _)| {
        let name_start = bytes
            .get(..equals)
            .unwrap_or_default()
            .iter()
            .rposition(|byte| !part_of_a_name(*byte))
            .map_or(0, |at| at + 1);
        let opened_by = name_start
            .checked_sub(1)
            .and_then(|at| bytes.get(at))
            .copied();
        matches!(opened_by, Some(b'?' | b'&' | b';' | b'#'))
            && text.get(name_start..equals).is_some_and(is_secret_name)
    })
}

/// Whether a parameter is named for a secret: its name is one of [`SECRET_PARAMS`], or ends in
/// one as a word of its own, behind `_`, `-` or `.` (`access_token`, `X-Amz-Signature`) or as
/// the last hump of a camelCase name (`apiKey`). Letters that merely end the same way are not a
/// word of their own: `rlkey`, `resourcekey`, `monkey`.
fn is_secret_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    SECRET_PARAMS.iter().any(|secret| {
        let Some(start) = bytes.len().checked_sub(secret.len()) else {
            return false;
        };
        let Some(ending) = bytes.get(start..) else {
            return false;
        };
        if !ending.eq_ignore_ascii_case(secret.as_bytes()) {
            return false;
        }
        match start.checked_sub(1).and_then(|at| bytes.get(at)) {
            None | Some(b'_' | b'-' | b'.') => true,
            Some(before) => {
                (before.is_ascii_lowercase() || before.is_ascii_digit())
                    && ending.first().is_some_and(u8::is_ascii_uppercase)
            }
        }
    })
}

/// The site a link is on, as `files.example.com`: lower case, without `www.`, a port or a
/// user name. `None` when the text does not start with a host name.
fn host_of(link: &str) -> Option<String> {
    let after_scheme = link.split_once("://").map_or(link, |(_, rest)| rest);
    let authority = after_scheme.split(['/', '?', '#']).next()?;
    let host = authority
        .rsplit_once('@')
        .map_or(authority, |(_, host)| host);
    let host = host.split(':').next()?.to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    let named = (4..=80).contains(&host.len())
        && host.contains('.')
        && !host.starts_with('.')
        && !host.ends_with('.')
        && host
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-'));
    named.then(|| host.to_owned())
}

// ---------------------------------------------------------------------------------------------
// Meeting ids, passcodes and passwords written out in a text
// ---------------------------------------------------------------------------------------------

// A meeting can be joined without its link: the meeting's number and its passcode are enough,
// and an invitation that is pasted into a note has both, each behind its label. So behind one
// of the labels below, the number or the word that follows is removed.
//
// - Behind `Meeting ID`, `Zoom ID` or `Webinar ID`: 8 to 13 digits, in groups or not.
// - Behind `Passcode:` or `Password:`: the next word, when it reads like something made up (it
//   has a digit, a sign, or a capital in the middle) and is 4 to 64 characters long. A passcode
//   of digits only is also taken without the colon.
//
// "Password hashing", "password: required" and "meeting ideas" stay as they are.

/// Labels behind which a meeting's number follows.
const ID_CUES: [&str; 3] = ["meeting id", "zoom id", "webinar id"];
/// Labels behind which a secret word follows.
const SECRET_CUES: [&str; 2] = ["passcode", "password"];
/// How many digits a meeting's number has.
const ACCESS_ID_DIGITS: RangeInclusive<usize> = 8..=13;
/// How long a passcode or password is.
const SECRET_LENGTH: RangeInclusive<usize> = 4..=64;
/// How many spaces may stand between a label, its colon and what follows.
const CUE_SPACES: usize = 3;

fn remove_access_details(text: &str) -> Cow<'_, str> {
    let bytes = text.as_bytes();
    // Every label holds one of these two; nearly every text holds neither.
    let holds = |needle: &[u8]| {
        bytes
            .windows(needle.len())
            .any(|window| window.eq_ignore_ascii_case(needle))
    };
    if !holds(b" id") && !holds(b"pass") {
        return Cow::Borrowed(text);
    }
    let mut cleaned: Option<String> = None;
    let mut copied_to = 0;
    let mut at = 0;
    while at < bytes.len() {
        let Some(detail) = access_detail_at(bytes, at) else {
            at += 1;
            continue;
        };
        // A label and what follows it are ASCII, so both ends are character boundaries.
        let cleaned = cleaned.get_or_insert_with(|| String::with_capacity(text.len()));
        cleaned.push_str(text.get(copied_to..detail.start).unwrap_or_default());
        cleaned.push_str(ACCESS_REMOVED);
        copied_to = detail.end;
        at = detail.end.max(at + 1);
    }
    match cleaned {
        None => Cow::Borrowed(text),
        Some(mut cleaned) => {
            cleaned.push_str(text.get(copied_to..).unwrap_or_default());
            Cow::Owned(cleaned)
        }
    }
}

/// When one of the labels starts at `at`: where the number or the word behind it is.
fn access_detail_at(bytes: &[u8], at: usize) -> Option<Range<usize>> {
    let inside_a_word = at
        .checked_sub(1)
        .and_then(|before| bytes.get(before))
        .is_some_and(u8::is_ascii_alphanumeric);
    if inside_a_word {
        return None;
    }
    // Where the label `cue` ends, when it stands here as words of their own.
    let ends_at = |cue: &str| {
        let end = at + cue.len();
        let stands_here = bytes
            .get(at..end)
            .is_some_and(|found| found.eq_ignore_ascii_case(cue.as_bytes()));
        let goes_on = bytes.get(end).is_some_and(u8::is_ascii_alphanumeric);
        (stands_here && !goes_on).then_some(end)
    };
    if let Some(end) = ID_CUES.iter().find_map(|cue| ends_at(cue)) {
        let (value, _) = behind_the_label(bytes, end);
        return meeting_number_at(bytes, value);
    }
    let (cue, end) = SECRET_CUES
        .iter()
        .find_map(|cue| Some((*cue, ends_at(cue)?)))?;
    let (value, marked) = behind_the_label(bytes, end);
    secret_word_at(bytes, value, marked, cue == "passcode")
}

/// Steps over the spaces and the one sign (`:`, `=`, `-` or `#`) between a label and what it
/// names. The flag says whether a `:` or `=` stood there.
fn behind_the_label(bytes: &[u8], from: usize) -> (usize, bool) {
    let spaces = |from: usize| {
        (0..CUE_SPACES)
            .take_while(|offset| bytes.get(from + offset) == Some(&b' '))
            .count()
    };
    let mut at = from + spaces(from);
    let sign = bytes.get(at).copied();
    let marked = matches!(sign, Some(b':' | b'='));
    if marked || matches!(sign, Some(b'-' | b'#')) {
        at += 1;
        at += spaces(at);
    }
    (at, marked)
}

/// A meeting's number that starts at `from`: groups of digits with one space or dash between
/// them, 8 to 13 digits in all.
fn meeting_number_at(bytes: &[u8], from: usize) -> Option<Range<usize>> {
    let group_length = |from: usize| {
        (from..)
            .take_while(|at| bytes.get(*at).is_some_and(u8::is_ascii_digit))
            .count()
    };
    let mut digits = group_length(from);
    let mut end = from + digits;
    loop {
        let joined = matches!(bytes.get(end), Some(b' ' | b'-'));
        let next = if joined { group_length(end + 1) } else { 0 };
        if next == 0 || digits + next > *ACCESS_ID_DIGITS.end() {
            break;
        }
        digits += next;
        end += 1 + next;
    }
    ACCESS_ID_DIGITS.contains(&digits).then_some(from..end)
}

/// A passcode or password that starts at `from`: one word that reads like something made up.
/// `marked` says that a `:` or `=` stood in front of it; without one, only a passcode made of
/// digits is taken (`digits_alone`).
fn secret_word_at(
    bytes: &[u8],
    from: usize,
    marked: bool,
    digits_alone: bool,
) -> Option<Range<usize>> {
    let part_of_a_word = |byte: &u8| {
        byte.is_ascii_graphic()
            && !matches!(
                byte,
                b',' | b';' | b'(' | b')' | b'[' | b']' | b'{' | b'}' | b'<' | b'>' | b'"' | b'\''
            )
    };
    let length = (from..)
        .take_while(|at| bytes.get(*at).is_some_and(part_of_a_word))
        .count();
    let word = bytes.get(from..from + length)?;
    // A full stop behind the word ends the sentence.
    let word = word
        .iter()
        .rposition(|byte| *byte != b'.')
        .and_then(|last| word.get(..=last))?;
    let all_digits = word.iter().all(u8::is_ascii_digit);
    let made_up = word.iter().any(u8::is_ascii_digit)
        || word.iter().any(|byte| b"!@#$%^&*~".contains(byte))
        || (word.iter().skip(1).any(u8::is_ascii_uppercase)
            && word.iter().any(u8::is_ascii_lowercase));
    let taken = word.first().is_some_and(u8::is_ascii_alphanumeric)
        && SECRET_LENGTH.contains(&word.len())
        && made_up
        && (marked || (digits_alone && all_digits));
    taken.then_some(from..from + word.len())
}

// ---------------------------------------------------------------------------------------------
// Phone numbers
// ---------------------------------------------------------------------------------------------

// What is masked as a phone number is exactly these three shapes, and nothing else:
//
// 1. An international number: it starts with `+` or `00` and has 8 to 15 digits behind that
//    (`+91 98765 43210`, `+1 (415) 555-0132`, `0044 20 7946 0958`).
// 2. An Indian mobile number: ten digits of which the first is 6, 7, 8 or 9, on their own or
//    behind `+91`, `91` or `0` (`9876543210`, `98765 43210`, `098765-43210`, `91 98765 43210`).
// 3. A number with its area code in brackets: 2 to 5 digits in brackets, then 6 to 9 more
//    (`(022) 2345-6789`).
//
// The groups of digits of one number may be written together, or with spaces, dashes or
// brackets between them. A mobile number is also taken when it is written in two fives or as
// three, three and four digits with dots, slashes or underscores between them (`98765.43210`,
// `987/654/3210`), and in five pairs behind a word that says it is a phone number
// (`Ph: 98 76 54 32 10`). The digits of Indian scripts, of Arabic and the full-width digits
// count like `0` to `9`.
//
// Left alone, although they have the digits: amounts (`15000`, `1,50,000`), ranges
// (`10000-15000`, `60000-80000`), years, dates and times, `10+2`, five two-digit marks in a
// row, ids of every kind this system makes (they hold a UUID), certificate numbers, digits
// glued to a word that is not a label for a phone number (a commit, a version), and numbers
// with a year joined on in front by a dash or a short group joined on behind
// (`REF-2026-9876543210`, `9876543210-01`). Also left alone, because the three shapes do not
// cover them: a landline written without brackets or a `+` (`022 2345 6789`), and long
// personal numbers such as a card or an identity number.

/// The fewest digits a masked number has: an international number of 8, or an area code of 2
/// with 6 more.
const PHONE_MIN_DIGITS: usize = 8;
/// How many digits an international number has behind its `+` or `00`.
const INTERNATIONAL_DIGITS: RangeInclusive<usize> = 8..=15;
/// How many digits an Indian mobile number has, without anything in front of it.
const MOBILE_DIGITS: usize = 10;
/// In how many groups those ten digits are written at most, as in `98 7654 32 10`.
const MOBILE_MAX_GROUPS: usize = 4;
/// And behind a word that says a phone number follows: in pairs, as in `Ph: 98 76 54 32 10`.
/// Without such a word, five pairs are five marks or five percentages.
const LABELLED_MOBILE_MAX_GROUPS: usize = 5;
const AREA_CODE_DIGITS: RangeInclusive<usize> = 2..=5;
const AFTER_AREA_CODE_DIGITS: RangeInclusive<usize> = 6..=9;
/// How many separator characters may stand between two groups of one number, as in
/// `(022) 2345` and `+1 (415)`. Three, as in `85 - 90`, is how separate numbers are written.
const MAX_GAP: usize = 2;
/// An opening bracket inside a number comes after its country code at the latest. After more
/// digits than this it starts something else, as in `85-90 (2024-25)`.
const DIGITS_BEFORE_BRACKET: usize = 3;
/// A group of at most this many digits, joined on behind a number by a dash, makes the number a
/// part of something longer: the running number of an id.
const COMPOUND_PART_DIGITS: usize = 4;
/// In front of a number, only a group of exactly this many digits does that: a year, as in
/// `REF-2026-9876543210`. One to three digits in front are a list number or a room
/// (`1-9876543210`, `Flat 12-9876543210`).
const YEAR_DIGITS: usize = 4;
/// How many groups one number can be written in.
const PHONE_MAX_GROUPS: usize = 8;

/// Words that say the digits behind them are a phone number. Digits glued to one of them are
/// not part of the word (`Ph9876543210`), and behind one of them a number may be written in
/// pairs.
const PHONE_LABELS: [&str; 11] = [
    "ph",
    "phone",
    "mob",
    "mobile",
    "tel",
    "telephone",
    "cell",
    "contact",
    "whatsapp",
    "wa",
    "call",
];
/// Words for "number", alone or behind one of [`PHONE_LABELS`]: `No9876543210`, `Mobile no.`.
const NUMBER_WORDS: [&str; 4] = ["no", "nos", "num", "number"];
/// The longest word that is looked at as a label.
const LABEL_MAX_LETTERS: usize = 20;

/// The first of each row of ten digits that is read like `0` to `9`: Arabic-Indic and its
/// eastern form, Devanagari, Bengali, Gurmukhi, Gujarati, Odia, Tamil, Telugu, Kannada,
/// Malayalam, and the full-width digits.
const DIGIT_ZEROS: [char; 12] = [
    '\u{0660}', '\u{06F0}', '\u{0966}', '\u{09E6}', '\u{0A66}', '\u{0AE6}', '\u{0B66}', '\u{0BE6}',
    '\u{0C66}', '\u{0CE6}', '\u{0D66}', '\u{FF10}',
];

/// The ASCII digit a digit of another script stands for.
fn ascii_digit_of(character: char) -> Option<u8> {
    if character.is_ascii() {
        return None;
    }
    DIGIT_ZEROS.iter().find_map(|zero| {
        let value = u32::from(character).checked_sub(u32::from(*zero))?;
        u8::try_from(value)
            .ok()
            .filter(|value| *value < 10)
            .map(|value| b'0' + value)
    })
}

/// `text` with the digits of other scripts written as ASCII digits, and for every byte of the
/// result the place in `text` it came from (with the length of `text` at the end). `None` when
/// `text` has no such digit, which is nearly always.
fn with_ascii_digits(text: &str) -> Option<(Vec<u8>, Vec<usize>)> {
    if text.is_ascii()
        || !text
            .chars()
            .any(|character| ascii_digit_of(character).is_some())
    {
        return None;
    }
    let mut bytes = Vec::with_capacity(text.len());
    let mut origin = Vec::with_capacity(text.len() + 1);
    for (at, character) in text.char_indices() {
        match ascii_digit_of(character) {
            Some(digit) => {
                bytes.push(digit);
                origin.push(at);
            }
            None => {
                let written = text
                    .get(at..at + character.len_utf8())
                    .unwrap_or_default()
                    .bytes();
                for (offset, byte) in written.enumerate() {
                    bytes.push(byte);
                    origin.push(at + offset);
                }
            }
        }
    }
    origin.push(text.len());
    Some((bytes, origin))
}

/// What may stand between two groups of digits of one number.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Separator {
    Space,
    Dash,
    Open,
    Close,
}

/// The separator that starts at `at`, and how many bytes it takes.
fn separator_at(bytes: &[u8], at: usize) -> Option<(Separator, usize)> {
    match bytes.get(at..)? {
        [b' ' | b'\t', ..] => Some((Separator::Space, 1)),
        [b'-', ..] => Some((Separator::Dash, 1)),
        [b'(', ..] => Some((Separator::Open, 1)),
        [b')', ..] => Some((Separator::Close, 1)),
        // A no-break space.
        [0xC2, 0xA0, ..] => Some((Separator::Space, 2)),
        // The spaces of fixed width, the thin space and the narrow no-break space.
        [0xE2, 0x80, 0x80..=0x8A | 0xAF, ..] => Some((Separator::Space, 3)),
        // The hyphens and dashes a keyboard or an editor puts in place of `-`, the em dash
        // among them, and the minus sign.
        [0xE2, 0x80, 0x90..=0x95, ..] | [0xE2, 0x88, 0x92, ..] => Some((Separator::Dash, 3)),
        _ => None,
    }
}

/// One group of digits: unbroken, or a mobile number written with dots, slashes or underscores
/// between its parts (see [`soft_mobile_end`]).
#[derive(Clone, Copy)]
struct Group {
    start: usize,
    end: usize,
    /// How many digits it has: fewer than its bytes when dots, slashes or underscores stand
    /// between them.
    digits: usize,
    /// `(` stands directly in front of it.
    opened: bool,
    /// `)` stands directly behind it.
    closed: bool,
    /// It is set apart from the group before it by a space or a bracket, and not only joined to
    /// it by dashes. See [`find_phones`].
    apart: bool,
}

impl Group {
    fn len(&self) -> usize {
        self.digits
    }

    fn digits<'a>(&self, bytes: &'a [u8]) -> impl DoubleEndedIterator<Item = u8> + 'a {
        bytes
            .get(self.start..self.end)
            .unwrap_or_default()
            .iter()
            .copied()
            .filter(u8::is_ascii_digit)
    }
}

/// Groups of digits that stand so close together that they may be one number: every group that
/// can be reached from the first with at most [`MAX_GAP`] separators between two of them.
///
/// Where a run ends depends on nothing but the text from its start on, so masking one number of
/// a text does not change which groups the others are read in. A few readings do depend on the
/// digits next to a number (a `+` glued to a digit, a number in two fives with more digits and
/// dots around it), and those digits can be a phone number that is masked too. That is why
/// [`mask_phones`] goes over a text until nothing more is found.
#[derive(Default)]
struct Run {
    /// Where the `+` in front of the first group is.
    plus: Option<usize>,
    /// `(` stands directly in front of that `+`, as in `(+91) 98765 43210`.
    opened_before_plus: bool,
    groups: Vec<Group>,
    /// Where the last group ends.
    end: usize,
    /// For each group: whether a phone number found in this run is made of it.
    taken: Vec<bool>,
    /// The phone numbers found: the first and the last group of each.
    phones: Vec<(usize, usize)>,
}

/// Whether a number can start at `at`: a digit, or a `+` or `(` in front of one. An id or a date
/// in brackets is not a number in brackets.
fn starts_a_number(bytes: &[u8], at: usize) -> bool {
    let number_at = |at: usize| {
        bytes.get(at).is_some_and(u8::is_ascii_digit)
            && !is_uuid_at(bytes, at)
            && !is_date_at(bytes, at)
    };
    match bytes.get(at) {
        Some(byte) if byte.is_ascii_digit() => true,
        Some(b'+') => number_at(at + 1),
        Some(b'(') => number_at(at + 1) || (bytes.get(at + 1) == Some(&b'+') && number_at(at + 2)),
        _ => false,
    }
}

/// The ASCII letters that stand directly in front of `end`, at most [`LABEL_MAX_LETTERS`].
fn word_before(bytes: &[u8], end: usize) -> &[u8] {
    let letters = (1..=LABEL_MAX_LETTERS.min(end))
        .take_while(|back| {
            bytes
                .get(end - back)
                .is_some_and(|byte| byte.is_ascii_alphabetic())
        })
        .count();
    bytes.get(end - letters..end).unwrap_or_default()
}

fn is_one_of(word: &[u8], words: &[&str]) -> bool {
    words
        .iter()
        .any(|known| word.eq_ignore_ascii_case(known.as_bytes()))
}

/// Whether `word` is one of [`PHONE_LABELS`], alone or with a word for "number" glued on
/// (`phoneno`, `MobileNumber`).
fn is_phone_label(word: &[u8]) -> bool {
    is_one_of(word, &PHONE_LABELS)
        || NUMBER_WORDS.iter().any(|number| {
            word.len()
                .checked_sub(number.len())
                .and_then(|split| Some((word.get(..split)?, word.get(split..)?)))
                .is_some_and(|(label, ending)| {
                    is_one_of(label, &PHONE_LABELS)
                        && ending.eq_ignore_ascii_case(number.as_bytes())
                })
        })
}

/// Whether the word glued on in front of `at` says that a phone number follows: `Ph`,
/// `WhatsApp`, `MobileNo`, `No`.
fn label_glued_before(bytes: &[u8], at: usize) -> bool {
    let word = word_before(bytes, at);
    !word.is_empty() && (is_phone_label(word) || is_one_of(word, &NUMBER_WORDS))
}

/// Whether a word that says "phone number" stands a little in front of `at`, as in
/// `Ph: `, `Mobile no. ` and `WhatsApp - `. A word for "number" alone is not enough here:
/// `Roll no.` and `S.No.` are followed by other numbers.
fn phone_label_before(bytes: &[u8], at: usize) -> bool {
    let back_over = |from: usize, most: usize| {
        let skipped = (1..=most.min(from))
            .take_while(|back| {
                matches!(
                    bytes.get(from - back),
                    Some(b' ' | b':' | b'.' | b'-' | b'#')
                )
            })
            .count();
        from - skipped
    };
    let end = back_over(at, 3);
    let word = word_before(bytes, end);
    if is_phone_label(word) {
        return true;
    }
    is_one_of(word, &NUMBER_WORDS) && {
        let end = back_over(end - word.len(), 2);
        is_phone_label(word_before(bytes, end))
    }
}

/// A mobile number written with dots, slashes or underscores between its parts: where it ends,
/// when one starts at `at`. Only the two ways people write one are taken, two fives
/// (`98765.43210`) and three, three and four (`987/654/3210`), and only when the number is not
/// a part of something longer written the same way (`1.98765.43210`, an address, a path).
fn soft_mobile_end(bytes: &[u8], at: usize) -> Option<usize> {
    let digits = |from: usize, count: usize| {
        (from..from + count).all(|at| bytes.get(at).is_some_and(u8::is_ascii_digit))
    };
    let soft = |at: usize| {
        bytes
            .get(at)
            .copied()
            .filter(|byte| matches!(byte, b'.' | b'/' | b'_'))
    };
    if !bytes
        .get(at)
        .is_some_and(|first| (b'6'..=b'9').contains(first))
    {
        return None;
    }
    let goes_on_in_front = at
        .checked_sub(2)
        .is_some_and(|before| digits(before, 1) && soft(before + 1).is_some());
    if goes_on_in_front {
        return None;
    }
    let end = if digits(at, 5) && soft(at + 5).is_some() && digits(at + 6, 5) {
        at + 11
    } else if digits(at, 3)
        && digits(at + 4, 3)
        && digits(at + 8, 4)
        && soft(at + 3).is_some()
        && soft(at + 3) == soft(at + 7)
    {
        at + 12
    } else {
        return None;
    };
    let goes_on_behind = digits(end, 1) || (soft(end).is_some() && digits(end + 1, 1));
    (!goes_on_behind).then_some(end)
}

/// Reads the groups of digits from `start` on, where [`starts_a_number`] is true, into `run`.
/// What `run` held before is gone; its memory is used again.
fn read_run(bytes: &[u8], start: usize, run: &mut Run) {
    run.plus = None;
    run.opened_before_plus = false;
    run.groups.clear();
    run.end = start;

    let mut at = start;
    if bytes.get(at) == Some(&b'(') {
        run.opened_before_plus = bytes.get(at + 1) == Some(&b'+');
        at += 1;
    }
    if bytes.get(at) == Some(&b'+') {
        // A `+` glued to a digit or to a word is not the sign of a number (`10+2`, `C+11`),
        // unless the word says that a phone number follows (`Tel+91...`). The digits behind it
        // are still looked at, without it.
        let glued = at
            .checked_sub(1)
            .and_then(|before| bytes.get(before))
            .is_some_and(|before| {
                before.is_ascii_digit()
                    || (before.is_ascii_alphabetic() && !label_glued_before(bytes, at))
            });
        if !glued {
            run.plus = Some(at);
        }
        at += 1;
    }

    let mut apart = true;
    loop {
        let group_start = at;
        let digits = match soft_mobile_end(bytes, at) {
            Some(end) => {
                at = end;
                MOBILE_DIGITS
            }
            None => {
                // An id that starts in the middle of a row of digits is still an id: the group
                // ends in front of it, and the caller steps over the id as a whole.
                while bytes.get(at).is_some_and(u8::is_ascii_digit)
                    && !(at > group_start && is_uuid_at(bytes, at))
                {
                    at += 1;
                }
                at - group_start
            }
        };
        run.groups.push(Group {
            start: group_start,
            end: at,
            digits,
            opened: group_start
                .checked_sub(1)
                .and_then(|before| bytes.get(before))
                == Some(&b'('),
            closed: bytes.get(at) == Some(&b')'),
            apart,
        });
        run.end = at;

        // What stands between this group and the next, if there is a next.
        let mut next = at;
        let mut gap = 0;
        apart = false;
        while gap < MAX_GAP {
            let Some((separator, length)) = separator_at(bytes, next) else {
                break;
            };
            apart |= separator != Separator::Dash;
            gap += 1;
            next += length;
        }
        let goes_on = gap > 0
            && bytes.get(next).is_some_and(u8::is_ascii_digit)
            // A date or an id is never part of a phone number.
            && !is_date_at(bytes, next)
            && !is_uuid_at(bytes, next);
        if !goes_on {
            return;
        }
        at = next;
    }
}

/// How often a text is gone over at most. Every pass that finds a number takes at least eight
/// digits out of the text, so this is far more than any text needs.
const MASK_ROUNDS: usize = 8;

/// Replaces phone numbers of the three shapes described at the top of this section.
///
/// One pass finds nearly every number. How a few are read depends on the digits right next to
/// them, and when those were a phone number themselves, they are gone after the pass: a `+`
/// that was glued to the last digit of another number is then the sign of a number, and a
/// number in two fives no longer has more digits and dots around it. So the text is gone over
/// again until nothing more is found, which is also what makes scrubbing a text twice the same
/// as scrubbing it once.
fn mask_phones(text: &str) -> Cow<'_, str> {
    let Cow::Owned(mut masked) = mask_phones_once(text) else {
        return Cow::Borrowed(text);
    };
    for _ in 1..MASK_ROUNDS {
        let again = match mask_phones_once(&masked) {
            Cow::Borrowed(_) => None,
            Cow::Owned(again) => Some(again),
        };
        match again {
            Some(again) => masked = again,
            None => break,
        }
    }
    Cow::Owned(masked)
}

fn mask_phones_once(text: &str) -> Cow<'_, str> {
    let spans: Vec<Range<usize>> = match with_ascii_digits(text) {
        None => phone_spans(text.as_bytes()),
        // The numbers are looked for in the text with ASCII digits, and taken out of the text
        // as it was written.
        Some((bytes, origin)) => phone_spans(&bytes)
            .into_iter()
            .filter_map(|span| Some(*origin.get(span.start)?..*origin.get(span.end)?))
            .collect(),
    };
    if spans.is_empty() {
        return Cow::Borrowed(text);
    }
    let mut masked = String::with_capacity(text.len());
    let mut copied_to = 0;
    for span in spans {
        // Both ends of a span are where a character starts: next to an ASCII digit, sign or
        // bracket, or at a digit of another script.
        masked.push_str(text.get(copied_to..span.start).unwrap_or_default());
        masked.push_str(PHONE_REMOVED);
        copied_to = span.end;
    }
    masked.push_str(text.get(copied_to..).unwrap_or_default());
    Cow::Owned(masked)
}

/// Where the phone numbers in `bytes` are, from the first to the last.
fn phone_spans(bytes: &[u8]) -> Vec<Range<usize>> {
    let mut spans = Vec::new();
    if bytes.iter().filter(|byte| byte.is_ascii_digit()).count() < PHONE_MIN_DIGITS {
        return spans;
    }
    let mut at = 0;
    let mut run = Run::default();
    while let Some(&byte) = bytes.get(at) {
        if byte.is_ascii_hexdigit() && is_uuid_at(bytes, at) {
            at += UUID_LENGTH;
            continue;
        }
        if !starts_a_number(bytes, at) {
            at += 1;
            continue;
        }
        if is_date_at(bytes, at) {
            at += DATE_LENGTH;
            continue;
        }
        read_run(bytes, at, &mut run);
        find_phones(bytes, &mut run);
        spans.extend(
            run.phones
                .iter()
                .map(|&(first, last)| span_of(&run, first, last)),
        );
        at = run.end.max(at + 1);
    }
    spans
}

/// One of the three shapes: whether these groups of digits, with or without a `+` in front,
/// are a phone number of that shape.
type Shape = fn(&[u8], &[Group], bool) -> bool;

/// Finds the phone numbers among the groups of `run`, in their order, into `run.phones`.
///
/// The groups are gone through from the left, and each number takes the groups it is made of.
/// A number is then left alone when it is only a part of something longer: when a group of
/// digits that belongs to no phone number is joined to it by nothing but a dash, a year in
/// front of it or a short group behind it, as in `REF-2026-9876543210-01`. Two phone numbers
/// joined that way, as in `9876543210-9123456780`, are two phone numbers.
fn find_phones(bytes: &[u8], run: &mut Run) {
    run.phones.clear();
    run.taken.clear();
    // Most runs are a year, a time or a count: too few digits for any of the shapes.
    if digit_count(&run.groups) < PHONE_MIN_DIGITS {
        return;
    }
    run.taken.resize(run.groups.len(), false);
    let mut first = 0;
    while first < run.groups.len() {
        let Some(last) = phone_from(bytes, run, first) else {
            first += 1;
            continue;
        };
        run.phones.push((first, last));
        for taken in run.taken.iter_mut().take(last + 1).skip(first) {
            *taken = true;
        }
        first = last + 1;
    }

    let (groups, taken) = (&run.groups, &run.taken);
    // The length of a group that belongs to no phone number.
    let loose = |index: usize| {
        let free = taken.get(index).is_some_and(|taken| !taken);
        groups.get(index).filter(|_| free).map(Group::len)
    };
    run.phones.retain(|&(first, last)| {
        let joined_before = first.checked_sub(1).and_then(&loose) == Some(YEAR_DIGITS)
            && groups.get(first).is_some_and(|group| !group.apart);
        let joined_after = loose(last + 1).is_some_and(|length| length <= COMPOUND_PART_DIGITS)
            && groups.get(last + 1).is_some_and(|next| !next.apart);
        !(joined_before || joined_after)
    });
}

/// The phone number that starts with group `first` of `run`: the group it ends with. The exact
/// shape of an Indian mobile number is tried first, so that a small number written behind it is
/// not taken for more of it; then the longest international number.
fn phone_from(bytes: &[u8], run: &Run, first: usize) -> Option<usize> {
    let latest = run
        .groups
        .len()
        .min(first.saturating_add(PHONE_MAX_GROUPS))
        .checked_sub(1)?;
    let shapes: [Shape; 3] = [is_indian_mobile, is_international, has_area_code];
    shapes.iter().find_map(|shape| {
        (first..=latest).rev().find(|&last| {
            let plus = first == 0 && run.plus.is_some();
            run.groups.get(first..=last).is_some_and(|groups| {
                brackets_sit_right(groups)
                    && !glued_to_a_word(bytes, run, first, last)
                    && shape(bytes, groups, plus)
            })
        })
    })
}

/// An opening bracket belongs inside a number only close to its start, behind a country code,
/// as in `+1 (415) 555-0132`. Behind more digits than that it starts something else, as in
/// `85-90 (2024-25)`: those groups are not one number.
fn brackets_sit_right(groups: &[Group]) -> bool {
    let mut digits_before = 0;
    groups.iter().enumerate().all(|(index, group)| {
        let fine = index == 0 || !group.opened || digits_before <= DIGITS_BEFORE_BRACKET;
        digits_before += group.len();
        fine
    })
}

/// Whether a letter stands directly in front of the groups `first..=last` of `run` or directly
/// behind them: digits glued to a word are part of the word. A word in front that says a phone
/// number follows is the one exception (`Ph9876543210`).
fn glued_to_a_word(bytes: &[u8], run: &Run, first: usize, last: usize) -> bool {
    let (Some(first_group), Some(last_group)) = (run.groups.get(first), run.groups.get(last))
    else {
        return true;
    };
    let starts_at = match run.plus {
        Some(plus) if first == 0 => plus,
        _ => first_group.start,
    };
    let word_in_front = starts_at
        .checked_sub(1)
        .and_then(|before| bytes.get(before))
        .is_some_and(u8::is_ascii_alphabetic)
        && !label_glued_before(bytes, starts_at);
    let word_behind = bytes
        .get(last_group.end)
        .is_some_and(u8::is_ascii_alphabetic);
    word_in_front || word_behind
}

/// The digits of several groups, one after another.
fn digits_of<'a>(bytes: &'a [u8], groups: &'a [Group]) -> impl Iterator<Item = u8> + 'a {
    groups.iter().flat_map(move |group| group.digits(bytes))
}

fn digit_count(groups: &[Group]) -> usize {
    groups.iter().map(Group::len).sum()
}

/// Ten digits of which the first is 6 to 9, on their own or behind `+91`, `91`, `0091` or `0`.
fn is_indian_mobile(bytes: &[u8], groups: &[Group], plus: bool) -> bool {
    let prefixes: &[&[u8]] = if plus {
        &[b"91"]
    } else {
        &[b"", b"0", b"91", b"0091"]
    };
    let total = digit_count(groups);
    prefixes.iter().any(|prefix| {
        total == prefix.len() + MOBILE_DIGITS
            && digits_of(bytes, groups)
                .take(prefix.len())
                .eq(prefix.iter().copied())
            && digits_of(bytes, groups)
                .nth(prefix.len())
                .is_some_and(|digit| (b'6'..=b'9').contains(&digit))
            && prefix_sits_right(groups, prefix, plus)
            && (written_like_a_mobile_number(bytes, groups, prefix.len(), MOBILE_MAX_GROUPS)
                || (written_like_a_mobile_number(
                    bytes,
                    groups,
                    prefix.len(),
                    LABELLED_MOBILE_MAX_GROUPS,
                ) && said_to_be_a_phone(bytes, groups)))
    })
}

/// Whether a word in front of these groups says that they are a phone number. A `+` or an
/// opening bracket in front of the first group is stepped over.
fn said_to_be_a_phone(bytes: &[u8], groups: &[Group]) -> bool {
    let Some(first) = groups.first() else {
        return false;
    };
    let signs = (1..=2usize.min(first.start))
        .take_while(|back| matches!(bytes.get(first.start - back), Some(b'+' | b'(')))
        .count();
    phone_label_before(bytes, first.start - signs)
}

/// A country code in front of the ten digits is a group of its own (`91 98765 43210`), or the
/// whole number is written without a break (`919876543210`). `9198765-43210` is not how anyone
/// writes a phone number; it is two other numbers. Behind a `+`, and for the single `0`, any
/// way of writing it is taken.
fn prefix_sits_right(groups: &[Group], prefix: &[u8], plus: bool) -> bool {
    if plus || prefix.len() < 2 || groups.len() == 1 {
        return true;
    }
    let mut lengths = groups.iter().map(Group::len);
    match (lengths.next(), lengths.next()) {
        (Some(first), _) if first == prefix.len() => true,
        // `00 91 98765 43210`
        (Some(2), Some(2)) => prefix.len() == 4,
        _ => false,
    }
}

/// How the ten digits behind `skip` digits of prefix are written: in at most `most` groups of
/// two or more digits. Only the first of those groups may have a bracket opened in front of
/// it: one that opens inside the ten digits starts something else, as in `95 (2019-2020)`.
/// Two or more groups that all end in `00` are round amounts next to each other
/// (`60000-80000`), not a phone number.
fn written_like_a_mobile_number(
    bytes: &[u8],
    groups: &[Group],
    mut skip: usize,
    most: usize,
) -> bool {
    let mut pieces = 0;
    let mut all_round = true;
    for group in groups {
        let length = group.len();
        if skip >= length {
            skip -= length;
            continue;
        }
        let piece = length - skip;
        skip = 0;
        if piece < 2 || (pieces > 0 && group.opened) {
            return false;
        }
        pieces += 1;
        let mut from_the_end = group.digits(bytes).rev();
        all_round &= from_the_end.next() == Some(b'0') && from_the_end.next() == Some(b'0');
    }
    (1..=most).contains(&pieces) && !(pieces > 1 && all_round)
}

/// A `+`, or `00` in its place, then a country code (which never starts with 0) and the rest:
/// 8 to 15 digits in all behind the `+` or the `00`.
fn is_international(bytes: &[u8], groups: &[Group], plus: bool) -> bool {
    let total = digit_count(groups);
    let mut digits = digits_of(bytes, groups);
    if plus {
        return INTERNATIONAL_DIGITS.contains(&total) && digits.next() != Some(b'0');
    }
    digits.next() == Some(b'0')
        && digits.next() == Some(b'0')
        && digits.next().is_some_and(|digit| digit != b'0')
        && INTERNATIONAL_DIGITS.contains(&total.saturating_sub(2))
}

/// An area code of 2 to 5 digits in brackets, then 6 to 9 digits in up to three groups of three
/// or more.
fn has_area_code(_bytes: &[u8], groups: &[Group], plus: bool) -> bool {
    let [code, rest @ ..] = groups else {
        return false;
    };
    !plus
        && code.opened
        && code.closed
        && AREA_CODE_DIGITS.contains(&code.len())
        && (1..=3).contains(&rest.len())
        && rest.iter().all(|group| group.len() >= 3)
        && AFTER_AREA_CODE_DIGITS.contains(&digit_count(rest))
}

/// The bytes to mask for the groups `first..=last` of `run`.
///
/// A bracket that opens in front of the number and closes behind it is not part of the number,
/// as in `(98765 43210)`; one that closes inside it is, as in `(022) 2345 6789`, and so is one
/// that closes a bracket opened inside it.
fn span_of(run: &Run, first: usize, last: usize) -> Range<usize> {
    let groups = &run.groups;
    let (Some(first_group), Some(last_group)) = (groups.get(first), groups.get(last)) else {
        return 0..0;
    };
    let inside = groups.get(first..=last).unwrap_or_default();
    // Brackets that are inside the span for certain: opened in front of a later group, closed
    // behind an earlier one.
    let opened_inside = inside.iter().skip(1).filter(|group| group.opened).count();
    let closed_inside = inside
        .iter()
        .take(inside.len().saturating_sub(1))
        .filter(|group| group.closed)
        .count();

    let plus = run.plus.filter(|_| first == 0);
    let (start, opened_in_front) = match plus {
        Some(plus) => (plus, run.opened_before_plus),
        None => (first_group.start, first_group.opened),
    };
    let start = if opened_in_front && closed_inside > opened_inside {
        start.saturating_sub(1)
    } else {
        start
    };
    let end = if last_group.closed && opened_inside > closed_inside {
        last_group.end + 1
    } else {
        last_group.end
    };
    start..end
}

const UUID_LENGTH: usize = 36;
const DATE_LENGTH: usize = 10;

/// `8-4-4-4-12` hexadecimal digits.
fn is_uuid_at(bytes: &[u8], start: usize) -> bool {
    let Some(candidate) = bytes.get(start..start + UUID_LENGTH) else {
        return false;
    };
    candidate.iter().enumerate().all(|(index, byte)| {
        if matches!(index, 8 | 13 | 18 | 23) {
            *byte == b'-'
        } else {
            byte.is_ascii_hexdigit()
        }
    })
}

/// `YYYY-MM-DD` with a plausible month and day, not followed by another digit.
fn is_date_at(bytes: &[u8], start: usize) -> bool {
    let Some(candidate) = bytes.get(start..start + DATE_LENGTH) else {
        return false;
    };
    let shaped = candidate.iter().enumerate().all(|(index, byte)| {
        if matches!(index, 4 | 7) {
            *byte == b'-'
        } else {
            byte.is_ascii_digit()
        }
    });
    let two = |index: usize| {
        let tens = candidate
            .get(index)
            .map_or(0, |byte| byte.wrapping_sub(b'0'));
        let ones = candidate
            .get(index + 1)
            .map_or(0, |byte| byte.wrapping_sub(b'0'));
        tens * 10 + ones
    };
    shaped
        && (1..=12).contains(&two(5))
        && (1..=31).contains(&two(8))
        && !bytes
            .get(start + DATE_LENGTH)
            .is_some_and(u8::is_ascii_digit)
}

// ---------------------------------------------------------------------------------------------
// The tripwire
// ---------------------------------------------------------------------------------------------

/// Why the tripwire stopped an answer. It holds the name of the field and never its value, so
/// it can be logged.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tripped {
    /// The key that tripped it: the never-name itself, or the key the string stood under.
    /// [`NOT_A_FIELD_NAME`] stands in for a key that is not one of this server's own names.
    pub field: String,
    /// `"never-name"` or `"link"`.
    pub why: &'static str,
}

/// What [`Tripped::field`] says for a key that may be data: a key with a capital, a space or a
/// sign in it is not one of this server's snake_case names, and is never written into a log.
pub const NOT_A_FIELD_NAME: &str = "(not a field name)";

/// Checks a finished answer. `Err` means it must not be sent.
///
/// - A key that names something which never leaves: see [`is_never_name`].
/// - A string, or a key, that still holds a link of a removed kind. One whole email address
///   under an email key is not a link, whatever its domain is.
pub fn tripwire(answer: &Value) -> Result<(), Tripped> {
    check(answer, "(top)")
}

fn check(value: &Value, under: &str) -> Result<(), Tripped> {
    match value {
        Value::String(text) if is_email_key(under) && is_one_address(text) => Ok(()),
        Value::String(text) if holds_removed_link(text) => Err(Tripped {
            field: loggable(under),
            why: "link",
        }),
        Value::Array(items) => items.iter().try_for_each(|item| check(item, under)),
        Value::Object(object) => object.iter().try_for_each(|(key, inner)| {
            if is_never_name(key) {
                return Err(Tripped {
                    field: loggable(key),
                    why: "never-name",
                });
            }
            if holds_removed_link(key) {
                return Err(Tripped {
                    field: loggable(under),
                    why: "link",
                });
            }
            check(inner, key)
        }),
        _ => Ok(()),
    }
}

/// Whether `key` names something that must never leave.
///
/// - One of [`NEVER_NAMES`] in any spelling: compared letter by letter, without regard to case
///   and skipping `_` and `-` (`ipAddress`, `ip_address` and `IP-Address` are the same name).
/// - A name built the way such fields are built, whatever stands in front of it: see
///   [`names_what_never_leaves`].
///
/// It runs for every key of every answer, so it builds no strings.
pub fn is_never_name(key: &str) -> bool {
    NEVER_NAMES
        .iter()
        .any(|never| plain_letters(never).eq(plain_letters(key)))
        || names_what_never_leaves(key)
}

/// The letters of a name as they are compared: lower case, without `_` and `-`.
fn plain_letters(name: &str) -> impl Iterator<Item = u8> + '_ {
    name.bytes()
        .filter(|byte| !matches!(byte, b'_' | b'-'))
        .map(|byte| byte.to_ascii_lowercase())
}

/// Whether the words of a name say that it holds something which never leaves, in snake_case,
/// camelCase or with any other sign between the words:
///
/// - an address of a machine or a browser: the word `ip` anywhere (`ip_addr`, `client_ip`),
///   `user` followed by `agent`;
/// - a link into a meeting or a signed link: `join`, `start`, `host`, `invite`, `meeting`,
///   `zoom` or `signed` followed by `url`, `uri` or `link`;
/// - a hash or a secret: a name that ends in `hash`, `token`, `secret`, `password` or
///   `passcode`;
/// - the id of an account, a file, an image or a meeting: a name that ends in `account_id`,
///   `file_id`, `attachment_id`, `image_id`, `media_id` or `meeting_id`, or the same with
///   `ids`.
fn names_what_never_leaves(key: &str) -> bool {
    let is = |word: &str, names: &[&str]| names.iter().any(|name| word.eq_ignore_ascii_case(name));
    let mut before_last: Option<&str> = None;
    let mut last: Option<&str> = None;
    for word in words(key) {
        let follows = |names: &[&str]| last.is_some_and(|last| is(last, names));
        if is(word, &["ip", "ips", "useragent"])
            || (is(word, &["agent"]) && follows(&["user"]))
            || (is(word, &["url", "urls", "uri", "link", "links"])
                && follows(&[
                    "join", "start", "host", "invite", "meeting", "zoom", "signed",
                ]))
        {
            return true;
        }
        before_last = last;
        last = Some(word);
    }
    let Some(last) = last else {
        return false;
    };
    is(
        last,
        &[
            "hash", "hashes", "token", "tokens", "secret", "password", "passcode",
        ],
    ) || (is(last, &["id", "ids"])
        && before_last.is_some_and(|word| {
            is(
                word,
                &["account", "file", "attachment", "image", "media", "meeting"],
            )
        }))
}

/// The words of a name: split at everything that is not a letter or a digit, and at the humps
/// of camelCase (`zoomMeetingId` is `zoom`, `Meeting`, `Id`; `clientIP` is `client`, `IP`;
/// `IPAddress` is `IP`, `Address`).
fn words(name: &str) -> impl Iterator<Item = &str> {
    let bytes = name.as_bytes();
    let between_words = |byte: &u8| byte.is_ascii() && !byte.is_ascii_alphanumeric();
    let mut at = 0;
    std::iter::from_fn(move || {
        while bytes.get(at).is_some_and(between_words) {
            at += 1;
        }
        let start = at;
        while let Some(byte) = bytes.get(at) {
            if between_words(byte) {
                break;
            }
            if at > start && byte.is_ascii_uppercase() {
                let before = bytes.get(at - 1).copied().unwrap_or_default();
                let hump = before.is_ascii_lowercase()
                    || before.is_ascii_digit()
                    || (before.is_ascii_uppercase()
                        && bytes.get(at + 1).is_some_and(u8::is_ascii_lowercase));
                if hump {
                    break;
                }
            }
            at += 1;
        }
        // A word starts and ends next to an ASCII character or at an end of the name.
        (at > start).then(|| name.get(start..at).unwrap_or_default())
    })
}

/// A field name as it may appear in a log line. This server's own names are snake_case, and
/// the staff API's are the ones in [`NEVER_NAMES`]. Anything else may be data that a tool used
/// as a key (a person's name, an address, a number), and is logged as [`NOT_A_FIELD_NAME`].
fn loggable(field: &str) -> String {
    let snake_case = (1..=40).contains(&field.len())
        && field.starts_with(|first: char| first.is_ascii_lowercase())
        && field
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_');
    if snake_case || field == "(top)" || NEVER_NAMES.contains(&field) {
        field.to_owned()
    } else {
        NOT_A_FIELD_NAME.to_owned()
    }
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

    fn scrubbed(text: &str) -> String {
        Scrub::masking_phones().text(text).into_owned()
    }

    #[test]
    fn text_without_links_or_numbers_is_returned_as_it_is() {
        for text in [
            "",
            "Asha Verma",
            "asha.verma@example.com",
            "Built a resume screener in Rust. Scored 8.5/10, top 5%.",
            "See https://github.com/example/repo and https://example.com/a?page=2&sort=name",
            "about.me/asha, contact.me, zoom.user, notzoom.us, zoom.us.example.org",
            "press key=Enter, then token=abc is shown (not a link)",
            "100%accurate, 50%de-duplicated and 20%off are not escapes of anything",
            "https://discord.com/channels/1/2, https://discord.com/invited-users and blog.co/meetup",
            "https://example.slack.com/archives/C012345 and https://slack.com/join-us",
        ] {
            assert!(
                matches!(Scrub::masking_phones().text(text), Cow::Borrowed(_)),
                "{text:?} became {:?}",
                scrubbed(text)
            );
        }
    }

    #[test]
    fn a_link_to_each_meeting_or_invite_service_is_removed() {
        for link in [
            "https://zoom.us/j/98765432101?pwd=abc",
            "https://us02web.zoom.us/j/123",
            "https://ZOOM.US/my/room",
            "http://zoom.com/j/123",
            "https://example.zoomgov.com/j/123",
            "zoom.us/j/98765432101",
            "https://meet.google.com/abc-defg-hij",
            "https://g.co/meet/olentra-standup",
            "https://teams.microsoft.com/l/meetup-join/19%3ameeting",
            "https://teams.live.com/meet/9312345678901",
            "https://example.webex.com/meet/someone",
            "https://webex.com/join",
            "https://join.slack.com/t/example/shared_invite/zt-abc",
            "https://example.slack.com/join/shared_invite/zt-2abc",
            "https://chat.whatsapp.com/AbCdEfGh",
            "https://discord.gg/abcdef",
            "https://discord.com/invite/AbCdEf",
            "https://discordapp.com/invite/AbCdEf",
            "https://t.me/joinchat/AAAA",
            "https://telegram.me/joinchat/AAAA",
            "t.me/somegroup",
            "https://example.com/redirect?to=https://zoom.us/j/1",
        ] {
            assert_eq!(scrubbed(link), LINK_REMOVED, "{link}");
            assert_eq!(
                scrubbed(&format!("Join at {link} tomorrow")),
                format!("Join at {LINK_REMOVED} tomorrow"),
                "{link}"
            );
            assert!(holds_removed_link(link), "{link}");
            assert!(!holds_removed_link(&scrubbed(link)), "{link}");
        }
        // Every listed place, as a link, on a subdomain and without a scheme.
        for place in LINK_HOSTS.iter().chain(&LINK_PLACES) {
            for link in [
                format!("https://{place}/j/98765432101"),
                format!("https://sub.{place}/abc?x=1"),
                format!("{place}/join/abcdef"),
            ] {
                assert_eq!(scrubbed(&link), LINK_REMOVED, "{link}");
            }
        }
    }

    /// Links as a mail gateway, a search engine or a chat program rewrites them: the real link
    /// is inside, written with percent escapes.
    const WRAPPED_LINKS: [&str; 9] = [
        "https://nam12.safelinks.protection.outlook.com/?url=https%3A%2F%2Fzoom.us%2Fj%2F98765432101%3Fpwd%3DabcDEF&data=05%7C02&sdata=xyz&reserved=0",
        "https://www.google.com/url?q=https%3A%2F%2Fmeet.google.com%2Fabc-defg-hij&sa=D",
        "https://l.facebook.com/l.php?u=https%3A%2F%2Fjoin.slack.com%2Ft%2Fexample%2Fshared_invite%2Fzt-abc",
        "https://example.com/r?url=https%3A%2F%2Fteams.microsoft.com%2Fl%2Fmeetup-join%2F19%253ameeting",
        "https://nam12.safelinks.protection.outlook.com/?url=https%3A%2F%2Fportal.example.com%2Fintern%2Fverify%3Ftoken%3DSECRET&reserved=0",
        "https://zoom%2Eus/j/123",
        // Wrapped twice, and three times.
        "https://example.com/r?u=https%253A%252F%252Fzoom.us%252Fj%252F1",
        "https://example.com/r?u=https%25253A%25252F%25252Fdiscord.gg%25252Fabc",
        "https://example.com/r?u=https%3a%2f%2fchat.whatsapp.com%2fAbCd",
    ];

    #[test]
    fn a_link_wrapped_inside_another_link_is_removed() {
        for link in WRAPPED_LINKS {
            assert_eq!(scrubbed(link), LINK_REMOVED, "{link}");
            assert_eq!(
                scrubbed(&format!("Sent as <{link}> by mail.")),
                format!("Sent as <{LINK_REMOVED}> by mail."),
                "{link}"
            );
            assert!(holds_removed_link(link), "{link}");
        }
        // An ordinary link with escapes in it stays, and so does a text with a per cent sign.
        for text in [
            "https://example.com/search?q=rust%20intern&page=2",
            "https://www.google.com/url?q=https%3A%2F%2Fexample.com%2Fportfolio&sa=D",
            "https://example.com/a%2Fb%3Fpage%3D2",
            "Scored 95%, 20% above the average (%zz is not an escape)",
        ] {
            assert_eq!(scrubbed(text), text);
            assert!(!holds_removed_link(text), "{text}");
        }
    }

    #[test]
    fn percent_escapes_are_read_and_a_text_without_any_is_not_copied() {
        assert_eq!(percent_decoded("no escapes here, 100% none"), None);
        assert_eq!(
            percent_decoded("https%3A%2F%2Fzoom%2eus").as_deref(),
            Some("https://zoom.us")
        );
        assert_eq!(percent_decoded("a%20b%2").as_deref(), Some("a b%2"));
        assert_eq!(percent_decoded("%25%32%35").as_deref(), Some("%25"));
        // Bytes that are not text in any encoding do not stop it.
        assert_eq!(
            percent_decoded("x%FFy").as_deref(),
            Some("x\u{fffd}y"),
            "an escape that is no character"
        );
        assert_eq!(percent_decoded("नमस्ते%20x").as_deref(), Some("नमस्ते x"));
    }

    #[test]
    fn a_link_with_a_secret_in_its_query_is_removed() {
        for link in [
            "https://cdn.example.com/media/a.jpg?exp=1767000000&sig=abcdef",
            "/intern/media/M-1/large.jpg?sig=abc",
            "https://example.com/login?token=abc123",
            "https://example.com/doc?id=7&access_token=abc",
            "https://example.com/join?pwd=secret",
            "https://example.com/api?api_key=abc",
            "https://example.com/api?api-key=abc",
            "https://example.com/api?apikey=abc",
            "https://example.com/api?apiKey=abc",
            "https://example.com/api?accessToken=abc",
            "https://example.com/api?KEY=abc",
            "https://example.com/api?APIKEY=abc",
            "https://bucket.example.com/f.pdf?X-Amz-Signature=abc&X-Amz-Expires=60",
            "https://storage.example.com/f.pdf?X-Goog-Signature=abc",
            "https://example.com/app#/reset?token=abc",
            "https://example.com/a?x=1&amp;sig=abc",
            "https://example.com/a?passcode=1234",
            "https://example.com/a?passwd=1234",
            "https://careers.example.com/careers/intern?invite=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde&role=software-engineer",
        ] {
            assert_eq!(scrubbed(link), LINK_REMOVED, "{link}");
            assert!(holds_removed_link(link), "{link}");
        }
        // The same words outside a query are just words, and a name that only ends in the same
        // letters is another name: these are ordinary links, and links to work stay whole.
        for text in [
            "https://example.com/token=abc",
            "https://example.com/a?page=2&sort=keyed",
            "https://example.com/a?monkeys=1",
            "https://example.com/a?monkey=1&turkey=2&reinvite=3",
            "the key= value pair",
            "https://www.dropbox.com/scl/fi/abc123/demo.mp4?rlkey=k3y0f7hefile&st=1a2b3c&dl=0",
            "https://drive.google.com/file/d/0B1abcDEF/view?usp=sharing&resourcekey=0-AbCdEfGh",
        ] {
            assert_eq!(scrubbed(text), text);
            assert!(!holds_removed_link(text), "{text}");
        }
    }

    #[test]
    fn a_secret_name_is_the_word_itself_or_ends_in_it_as_a_word() {
        for secret in SECRET_PARAMS {
            for name in [
                secret.to_owned(),
                secret.to_uppercase(),
                format!("x_{secret}"),
                format!("X-Amz-{secret}"),
                format!("a.{secret}"),
            ] {
                assert!(is_secret_name(&name), "{name}");
            }
            // Glued on behind other letters it is another word.
            assert!(!is_secret_name(&format!("rl{secret}")), "rl{secret}");
        }
        for name in ["apiKey", "accessToken", "sessionSecret", "v2Key"] {
            assert!(is_secret_name(name), "{name}");
        }
        for name in [
            "rlkey",
            "resourcekey",
            "monkey",
            "keyed",
            "token_id",
            "page",
            "",
            "k",
            "designature",
        ] {
            assert!(!is_secret_name(name), "{name}");
        }
    }

    #[test]
    fn only_the_link_is_removed_and_the_words_around_it_stay() {
        assert_eq!(
            scrubbed(
                "Standup: [join here](https://zoom.us/j/1?pwd=x), 10am. Notes: https://example.com/notes"
            ),
            format!("Standup: [join here]({LINK_REMOVED}), 10am. Notes: https://example.com/notes")
        );
        assert_eq!(
            scrubbed("<https://join.slack.com/t/x/shared_invite/zt-1> and \"https://t.me/x\""),
            format!("<{LINK_REMOVED}> and \"{LINK_REMOVED}\"")
        );
        assert_eq!(
            scrubbed("नमस्ते https://meet.google.com/abc-defg-hij धन्यवाद 🙏"),
            format!("नमस्ते {LINK_REMOVED} धन्यवाद 🙏")
        );
        // Two links with nothing between them but a comma go together.
        assert_eq!(
            scrubbed("https://zoom.us/j/1,https://example.com/x"),
            LINK_REMOVED
        );
    }

    #[test]
    fn a_link_field_says_which_site_a_removed_link_was_on() {
        let scrub = Scrub::masking_phones();
        for (link, shown) in [
            // A signed link to a file: gone, but staff can tell where the file is.
            (
                "https://files.example.com/decks/landing.pdf?X-Amz-Signature=abc&X-Amz-Expires=600",
                "[link removed: files.example.com]",
            ),
            (
                "https://www.Example.com:8443/video.mp4?token=abc",
                "[link removed: example.com]",
            ),
            (
                "  https://user@cdn.example.org/a?sig=1  ",
                "[link removed: cdn.example.org]",
            ),
            (
                "storage.example.com/a.mp4?sig=1",
                "[link removed: storage.example.com]",
            ),
            // A meeting or invite service is not named, on its own or inside another link.
            ("https://zoom.us/rec/share/abc", LINK_REMOVED),
            ("https://us02web.zoom.us/rec/share/abc?pwd=x", LINK_REMOVED),
            (
                "https://example.com/r?url=https%3A%2F%2Fzoom.us%2Fj%2F1",
                "[link removed: example.com]",
            ),
            // Nothing that reads as a site: only the mark.
            ("/intern/media/M-1/large.jpg?sig=abc", LINK_REMOVED),
        ] {
            let field = scrub.link_cut(link, 300);
            assert_eq!(field, shown, "{link}");
            // What a link field shows passes the scrub of the whole answer unchanged, and the
            // tripwire.
            assert_eq!(scrubbed(&field), field, "{link}");
            assert!(!holds_removed_link(&field), "{link}");
        }
        // A link that is not removed, and a value that is more than one link, are scrubbed and
        // cut like any text.
        for (value, shown) in [
            (
                "https://github.com/asha-verma-example/landing-3d",
                "https://github.com/asha-verma-example/landing-3d".to_owned(),
            ),
            (
                "https://www.dropbox.com/scl/fi/abc123/demo.mp4?rlkey=k3y0f7hefile&dl=0",
                "https://www.dropbox.com/scl/fi/abc123/demo.mp4?rlkey=k3y0f7hefile&dl=0".to_owned(),
            ),
            (
                "see https://files.example.com/a.pdf?sig=abc or call 9876543210",
                format!("see {LINK_REMOVED} or call {PHONE_REMOVED}"),
            ),
            ("", String::new()),
        ] {
            assert_eq!(scrub.link_cut(value, 300), shown, "{value}");
        }
        assert!(
            scrub
                .link_cut(&format!("https://example.com/{}", "x".repeat(400)), 300)
                .ends_with(shape::CUT_MARKER)
        );
        assert_eq!(
            host_of("https://Example.COM/a").as_deref(),
            Some("example.com")
        );
        for no_host in [
            "",
            "/a/b?sig=1",
            "localhost/a",
            "https://exa mple.com",
            "https://.com",
        ] {
            assert_eq!(host_of(no_host), None, "{no_host:?}");
        }
    }

    // ---- meeting ids, passcodes and passwords ----

    #[test]
    fn a_meeting_id_and_its_passcode_are_removed_where_they_are_written_out() {
        for (text, cleaned) in [
            (
                "Zoom Meeting ID: 987 6543 2101, Passcode: 482913",
                format!("Zoom Meeting ID: {ACCESS_REMOVED}, Passcode: {ACCESS_REMOVED}"),
            ),
            (
                "meeting id 98765432101 passcode 482913",
                format!("meeting id {ACCESS_REMOVED} passcode {ACCESS_REMOVED}"),
            ),
            (
                "Join Zoom\nMeeting ID: 987-6543-2101\nPasscode: aB3xYz\n",
                format!("Join Zoom\nMeeting ID: {ACCESS_REMOVED}\nPasscode: {ACCESS_REMOVED}\n"),
            ),
            (
                "Webinar ID - 876 5432 1098.",
                format!("Webinar ID - {ACCESS_REMOVED}."),
            ),
            (
                "Personal Meeting ID #9876543210 (zoom id 123 456 789)",
                format!("Personal Meeting ID #{ACCESS_REMOVED} (zoom id {ACCESS_REMOVED})"),
            ),
            (
                "Wifi password: Admin@123. Password = hunter2, PASSWORD:Xy7Qp2",
                format!(
                    "Wifi password: {ACCESS_REMOVED}. Password = {ACCESS_REMOVED}, PASSWORD:{ACCESS_REMOVED}"
                ),
            ),
            // Only the number behind the label, also when another follows it.
            (
                "Meeting ID: 987 6543 2101 482913",
                format!("Meeting ID: {ACCESS_REMOVED} 482913"),
            ),
        ] {
            assert_eq!(scrubbed(text), cleaned, "{text}");
            // And nothing more the second time.
            assert_eq!(scrubbed(&cleaned), cleaned, "{text}");
            // In both ways of scrubbing: a meeting's number is not a phone number that a caller
            // may ask for.
            assert_eq!(Scrub::links_only().text(text), cleaned, "{text}");
        }
    }

    #[test]
    fn the_words_for_a_meeting_or_a_password_alone_change_nothing() {
        for text in [
            "Implemented password hashing with bcrypt and a password reset flow",
            "Password: required. Password: must have 8 characters",
            "password: 8+ characters, passcode: see the invite",
            "Reset password 3 times; passwords are hashed; the password is hunter2",
            "Passcode 12 is wrong, passcode ABC too",
            "Shared meeting ideas; meeting id 42; Meeting ID: TBD; valid id 12345678",
            "Meeting ID: 12345678901234567890",
            "Compassword: Xy7Qp2 and forgot_password_url",
            "Bypass: Xy7Qp2",
        ] {
            assert_eq!(scrubbed(text), text);
            assert!(
                matches!(remove_access_details(text), Cow::Borrowed(_)),
                "{text}"
            );
        }
    }

    // ---- email addresses ----

    #[test]
    fn one_whole_address_is_told_from_everything_else() {
        for address in [
            "asha.verma@example.com",
            "9876543210@example.com",
            "ravi.9876543210@example.com",
            "9234567890@mail.example.org",
            "ravi_9876543210@example.com",
            "ravi+919876543210@example.com",
            "not-a-real-mailbox@zoom.us",
            "a@b.example",
            "Asha.Verma+intern@Sub-Domain.Example.org",
        ] {
            assert!(is_one_address(address), "{address}");
        }
        let long_mailbox = format!("{}@example.com", "a".repeat(65));
        let long_address = format!("a@{}com", "b.".repeat(130));
        for not_one in [
            "",
            "asha",
            "@example.com",
            "asha@",
            "asha@example",
            "asha@@example.com",
            "asha@example..com",
            "asha@.example.com",
            "asha@example.com.",
            "asha@-example.com",
            "asha@example.c",
            "asha@example.123",
            "asha verma@example.com",
            " asha@example.com",
            "asha@example.com ",
            "asha@example.com, ravi@example.com",
            "Asha <asha@example.com>",
            "asha@example.com?subject=x",
            "mailto:asha@example.com",
            "asha@example.com/zoom.us/j/1",
            // A percent escape could hide a link, so it is not part of the plain shape.
            "https%3A%2F%2Fzoom.us%2Fj%2F1@example.com",
            "o'brien@example.com",
            "अशा@example.com",
            long_mailbox.as_str(),
            long_address.as_str(),
        ] {
            assert!(!is_one_address(not_one), "{not_one:?}");
        }
    }

    #[test]
    fn an_address_is_passed_on_whole_and_anything_else_in_its_field_is_scrubbed() {
        let scrub = Scrub::masking_phones();
        for address in [
            "ravi.9876543210@example.com",
            "9234567890@mail.example.org",
            "ravi_9876543210@example.com",
            "ravi+919876543210@example.com",
            "not-a-real-mailbox@zoom.us",
        ] {
            assert_eq!(scrub.email(address, 160), address);
            // As free text the same characters are a phone number or the name of a meeting
            // service, which is why an address has a field and a shaper of its own.
            assert_ne!(scrubbed(address), address, "{address}");
        }
        assert_eq!(
            scrub.email("call 9876543210", 160),
            format!("call {PHONE_REMOVED}")
        );
        assert_eq!(
            scrub.email("asha@example.com https://zoom.us/j/1", 160),
            format!("asha@example.com {LINK_REMOVED}")
        );
        assert_eq!(scrub.email("", 160), "");
        assert!(
            scrub
                .email(&format!("{}@example.com", "a".repeat(300)), 160)
                .ends_with(shape::CUT_MARKER)
        );
    }

    #[test]
    fn an_address_keeps_its_shape_only_under_an_email_key() {
        for key in ["email", "to", "reviewer_email"] {
            assert!(is_email_key(key), "{key}");
            assert_eq!(Holds::under(key), Holds::Email);
        }
        for key in [
            "emails",
            "email_delivery",
            "note",
            "from",
            "total",
            "mailto",
        ] {
            assert!(!is_email_key(key), "{key}");
        }
        assert_eq!(Holds::under("application_id"), Holds::Id);
        assert_eq!(Holds::under("bio"), Holds::Text);
        assert!(Holds::Email.one_unit("9876543210@example.com"));
        assert!(!Holds::Email.one_unit("call 9876543210"));
        assert!(Holds::Id.one_unit("OL-9876543210"));
        assert!(!Holds::Text.one_unit("OL-9876543210"));

        let mut answer = json!({
            "email": "9876543210@example.com",
            "to": ["ravi.9876543210@example.com", "not-a-real-mailbox@zoom.us", "ring 9876543210"],
            "reviewer_email": "ravi+919876543210@example.com",
            "note": "write to 9876543210@example.com or not-a-real-mailbox@zoom.us",
            "college": "9876543210@example.com",
            "rows": [{ "email": "not-a-real-mailbox@zoom.us https://zoom.us/j/1" }]
        });
        Scrub::masking_phones().value(&mut answer);
        assert_eq!(
            answer,
            json!({
                "email": "9876543210@example.com",
                "to": ["ravi.9876543210@example.com", "not-a-real-mailbox@zoom.us", format!("ring {PHONE_REMOVED}")],
                "reviewer_email": "ravi+919876543210@example.com",
                // In running text, and in a field that is not for an address, a number is a
                // number and the name of a meeting service is a link.
                "note": format!("write to {PHONE_REMOVED}@example.com or {LINK_REMOVED}"),
                "college": format!("{PHONE_REMOVED}@example.com"),
                "rows": [{ "email": format!("{LINK_REMOVED} {LINK_REMOVED}") }]
            })
        );
        assert_eq!(tripwire(&answer), Ok(()));
        // The tripwire knows the same rule: an address at a meeting service is not a link under
        // an email key, and is one anywhere else.
        assert_eq!(
            tripwire(&json!({ "email": "not-a-real-mailbox@zoom.us" })),
            Ok(())
        );
        assert_eq!(
            tripwire(&json!({ "to": ["not-a-real-mailbox@zoom.us"] })),
            Ok(())
        );
        assert_eq!(
            tripwire(&json!({ "note": "not-a-real-mailbox@zoom.us" }))
                .unwrap_err()
                .why,
            "link"
        );
        assert_eq!(
            tripwire(&json!({ "email": "not-a-real-mailbox@zoom.us/j/1" }))
                .unwrap_err()
                .field,
            "email"
        );
    }

    // ---- phone numbers ----

    /// Every way of writing a number that is masked, by the rule that takes it.
    const INTERNATIONAL: [&str; 13] = [
        "+91 98765 43210",
        "+91-98765-43210",
        "+919876543210",
        "+9876543210",
        "+1 (415) 555-0132",
        "+1-415-555-0132",
        "+44 20 7946 0958",
        "+65 6123 4567",
        "+298 123456",
        "0091 98765 43210",
        "0044 20 7946 0958",
        "001 415 555 0132",
        "+९१ ९८७६५ ४३२१०",
    ];
    const INDIAN_MOBILE: [&str; 31] = [
        "9876543210",
        "6000012345",
        "7012345678",
        "8123456789",
        "98765 43210",
        "98765-43210",
        "987 654 3210",
        "9876 543 210",
        "98 7654 32 10",
        "09876543210",
        "098765 43210",
        "0 98765 43210",
        "919876543210",
        "91 98765 43210",
        "91-9876543210",
        "00919876543210",
        "00 91 98765 43210",
        "98765\u{a0}43210",
        // A tab, an em dash and a minus sign between the halves.
        "98765\t43210",
        "98765\u{2014}43210",
        "98765\u{2212}43210",
        // Dots, slashes and underscores, in the two ways a mobile number is split.
        "98765.43210",
        "98765/43210",
        "98765_43210",
        "987.654.3210",
        "987/654/3210",
        "+91 98765.43210",
        // The digits of other scripts.
        "९८७६५४३२१०",
        "９８７６５４３２１０",
        "৯৮৭৬৫ ৪৩২১০",
        "٩٨٧٦٥٤٣٢١٠",
    ];
    const WITH_AREA_CODE: [&str; 5] = [
        "(022) 2345-6789",
        "(022) 23456789",
        "(0484) 234 5678",
        "(415) 555-0132",
        "(011) 2345 6789",
    ];

    #[test]
    fn a_phone_number_of_each_of_the_three_shapes_is_masked() {
        let phones = INTERNATIONAL
            .iter()
            .chain(&INDIAN_MOBILE)
            .chain(&WITH_AREA_CODE);
        for phone in phones {
            assert_eq!(scrubbed(phone), PHONE_REMOVED, "{phone}");
            assert_eq!(
                scrubbed(&format!("Call {phone}, please.")),
                format!("Call {PHONE_REMOVED}, please."),
                "{phone}"
            );
            // In brackets, at the end of a sentence, and behind a label.
            assert_eq!(
                scrubbed(&format!("Asha ({phone}).")),
                format!("Asha ({PHONE_REMOVED})."),
                "{phone}"
            );
            assert_eq!(
                scrubbed(&format!("Ph:{phone}\nnext line")),
                format!("Ph:{PHONE_REMOVED}\nnext line"),
                "{phone}"
            );
        }
    }

    #[test]
    fn a_phone_number_is_found_among_other_words_and_numbers() {
        assert_eq!(
            scrubbed("Ph:9876543210 / WhatsApp-9876543211"),
            format!("Ph:{PHONE_REMOVED} / WhatsApp-{PHONE_REMOVED}")
        );
        assert_eq!(
            scrubbed("9876543210, 9123456780 and 98765 43210"),
            format!("{PHONE_REMOVED}, {PHONE_REMOVED} and {PHONE_REMOVED}")
        );
        // Two numbers with only a space or a dash between them are two numbers.
        assert_eq!(
            scrubbed("9876543210 9123456780"),
            format!("{PHONE_REMOVED} {PHONE_REMOVED}")
        );
        assert_eq!(
            scrubbed("9876543210-9123456780"),
            format!("{PHONE_REMOVED}-{PHONE_REMOVED}")
        );
        assert_eq!(
            scrubbed("987 654 3210-9123456780"),
            format!("{PHONE_REMOVED}-{PHONE_REMOVED}")
        );
        assert_eq!(
            scrubbed("9123456780-987 654 3210"),
            format!("{PHONE_REMOVED}-{PHONE_REMOVED}")
        );
        assert_eq!(
            scrubbed("98765-43210/91234-56780"),
            format!("{PHONE_REMOVED}/{PHONE_REMOVED}")
        );
        // A number right next to another is read once more when the first one is gone: it is
        // then no longer the end of a longer row of digits and dots.
        assert_eq!(
            scrubbed("9876543210+919123456780"),
            format!("{PHONE_REMOVED}+{PHONE_REMOVED}")
        );
        assert_eq!(
            scrubbed("9876543210.98765.43210"),
            format!("{PHONE_REMOVED}.{PHONE_REMOVED}")
        );
        assert_eq!(
            scrubbed("98765.43210/00 9876598765"),
            format!("{PHONE_REMOVED}/{PHONE_REMOVED}")
        );
        // Brackets around a number stay; brackets inside one go with it.
        assert_eq!(
            scrubbed("Asha (9876543210) or ((022) 2345-6789) or (+1 (415) 555-0132)"),
            format!("Asha ({PHONE_REMOVED}) or ({PHONE_REMOVED}) or ({PHONE_REMOVED})")
        );
        assert_eq!(scrubbed("(+91) 98765 43210"), PHONE_REMOVED);
        assert_eq!(scrubbed("(91) 98765 43210"), PHONE_REMOVED);
        assert_eq!(scrubbed("+91 (98765 43210)"), PHONE_REMOVED);
        assert_eq!(
            scrubbed("https://wa.me/919876543210"),
            format!("https://wa.me/{PHONE_REMOVED}")
        );
        // Next to a date, a year or other digits, only the phone number goes.
        assert_eq!(
            scrubbed("2026-12-25 9876543210"),
            format!("2026-12-25 {PHONE_REMOVED}")
        );
        assert_eq!(
            scrubbed("25-12-2026 9876543210"),
            format!("25-12-2026 {PHONE_REMOVED}")
        );
        assert_eq!(
            scrubbed("25/12/2026 98765/43210"),
            format!("25/12/2026 {PHONE_REMOVED}")
        );
        assert_eq!(
            scrubbed("9876543210 2026-12-25"),
            format!("{PHONE_REMOVED} 2026-12-25")
        );
        assert_eq!(
            scrubbed("1111 2222 3333 4444 5555 9876543210"),
            format!("1111 2222 3333 4444 5555 {PHONE_REMOVED}")
        );
        assert_eq!(
            scrubbed("100000000000000000000000 9876543210"),
            format!("100000000000000000000000 {PHONE_REMOVED}")
        );
        // An Indian number is taken at its exact length, so what follows it stays.
        assert_eq!(
            scrubbed("+91 98765 43210 12 Dec"),
            format!("{PHONE_REMOVED} 12 Dec")
        );
        assert_eq!(
            scrubbed("room 12 9876543210 5 pm"),
            format!("room 12 {PHONE_REMOVED} 5 pm")
        );
        // In any script, and next to characters of more than one byte.
        assert_eq!(
            scrubbed("फ़ोन 98765 43210 पर"),
            format!("फ़ोन {PHONE_REMOVED} पर")
        );
        assert_eq!(
            scrubbed("फ़ोन ९८७६५ ४३२१० पर, दूसरा ९१२३४५६७८०।"),
            format!("फ़ोन {PHONE_REMOVED} पर, दूसरा {PHONE_REMOVED}।")
        );
        assert_eq!(scrubbed("☎9876543210✔"), format!("☎{PHONE_REMOVED}✔"));
    }

    #[test]
    fn a_label_glued_to_a_number_does_not_hide_it() {
        for (text, masked) in [
            ("Ph9876543210", format!("Ph{PHONE_REMOVED}")),
            (
                "mob9876543210 call me",
                format!("mob{PHONE_REMOVED} call me"),
            ),
            ("WhatsApp9876543210", format!("WhatsApp{PHONE_REMOVED}")),
            ("PhoneNo9876543210", format!("PhoneNo{PHONE_REMOVED}")),
            (
                "Contact number9876543210",
                format!("Contact number{PHONE_REMOVED}"),
            ),
            ("No9876543210", format!("No{PHONE_REMOVED}")),
            ("TEL98765-43210", format!("TEL{PHONE_REMOVED}")),
            // A `+` glued to such a word is the sign of a number, and goes with it.
            ("WhatsApp+919876543210", format!("WhatsApp{PHONE_REMOVED}")),
            ("Tel+14155550132", format!("Tel{PHONE_REMOVED}")),
            ("Tel:+91-9876543210", format!("Tel:{PHONE_REMOVED}")),
            // Glued to any other word, a `+` is not; the digits behind it are still looked at.
            ("x+919876543210", format!("x+{PHONE_REMOVED}")),
        ] {
            assert_eq!(scrubbed(text), masked, "{text}");
            assert_eq!(scrubbed(&masked), masked, "{text}");
        }
        // Digits glued to any other word are part of the word.
        for text in [
            "x9876543210",
            "graph9876543210",
            "Bruno9876543210",
            "piano9876543210",
            "9876543210x",
            "Ph9876543210x",
            "C+11987654321",
        ] {
            assert_eq!(scrubbed(text), text);
        }
    }

    #[test]
    fn a_list_number_or_a_room_in_front_of_a_phone_number_does_not_hide_it() {
        assert_eq!(
            scrubbed("1-9876543210, 2-9123456780"),
            format!("1-{PHONE_REMOVED}, 2-{PHONE_REMOVED}")
        );
        assert_eq!(scrubbed("091-9876543210"), format!("091-{PHONE_REMOVED}"));
        assert_eq!(
            scrubbed("Flat 12-9876543210"),
            format!("Flat 12-{PHONE_REMOVED}")
        );
        assert_eq!(
            scrubbed("REF-12-9876543210"),
            format!("REF-12-{PHONE_REMOVED}")
        );
        // A year in front, or a short group behind, makes it a part of an id.
        for text in ["REF-2026-9876543210", "2026-9876543210", "9876543210-01"] {
            assert_eq!(scrubbed(text), text);
        }
    }

    #[test]
    fn five_pairs_are_a_phone_number_only_behind_a_word_that_says_so() {
        for (text, masked) in [
            ("Ph: 98 76 54 32 10", format!("Ph: {PHONE_REMOVED}")),
            (
                "Mobile no. 98 76 54 32 10",
                format!("Mobile no. {PHONE_REMOVED}"),
            ),
            (
                "WhatsApp - 98-76-54-32-10",
                format!("WhatsApp - {PHONE_REMOVED}"),
            ),
            ("call (98 76 54 32 10)", format!("call ({PHONE_REMOVED})")),
            ("phone +91 98 76 54 32 10", format!("phone {PHONE_REMOVED}")),
        ] {
            assert_eq!(scrubbed(text), masked, "{text}");
        }
        // Without one they are five marks, five percentages, or a roll number.
        for text in [
            "98 76 54 32 10",
            "Marks: 78 85 92 67 71",
            "Scored 78 85 92 67 71 in five subjects",
            "Roll no. 78 85 92 67 71",
            "S.No. 98 76 54 32 10",
            "78-85-92-67-71",
        ] {
            assert_eq!(scrubbed(text), text);
        }
    }

    #[test]
    fn amounts_ranges_years_dates_ids_and_certificate_numbers_are_left_alone() {
        let amounts = [
            "15000",
            "Stipend ₹15,000 per month for 12 weeks",
            "1,50,000 a year",
            "Rs. 600000",
            "INR 1200000 to 1800000",
            "9,876,543,210",
            "6500000 per year",
            "+15000 bonus",
            "100000000000000000000000",
            "98765.4321",
            "Total 9876543.21 units",
        ];
        let ranges = [
            "10000-15000",
            "10000 - 15000",
            "10000 to 15000",
            "60000-80000",
            "60000 80000",
            "60000\t80000",
            "70000-90000 a month",
            "8000-12000",
            "9000-120000",
            "600000-800000",
            "80000-100000",
            "85-90",
            "Scored 85 - 90 (2024-25)",
            "Scored 85-90 (2024-25)",
            "8-10 hours a week",
        ];
        let education = [
            // How higher secondary school is written in India, with years behind it.
            "Completed 10+2 2019-2021 from DPS",
            "10+2 (2019-2021), B.Tech 2021-2025",
            // A mark or a rank, and the school year in brackets.
            "Class 12: 95 (2019-2020)",
            "Rank 67 (2021-2022)",
            "CGPA 8.52/10 (2019-2023), 92.4% in 10+2",
        ];
        let years_dates_and_times = [
            "2026",
            "2019-2023, CGPA 8.52/10",
            "2024-25",
            "2026-12-25",
            "(2026-12-25)",
            "25-12-2026",
            "25/12/2026",
            "25.12.2026",
            "2026-12-25T10:30:00.000Z",
            "2026-12-25 10:30:00",
            "from 2026-12-25 to 2027-01-05",
            "12 Dec 2026, 10:30 to 11:30",
            "Batch 98 2026-12-25",
            "Ranks 12, 15 and 19 of 2,400 in 2025",
        ];
        let ids = [
            "OL-0b1e2f3a-4567-4901-a345-678901234567",
            "OL-12345678-1234-1234-1234-123456789012",
            "(OL-98765432-1234-1234-1234-987654321098)",
            "12 98765432-1234-4234-8234-987654321098",
            "ATSN-ATS-12345678-1234-1234-1234-123456789012-2026-12-25",
            "TEAM-aaaaaaaa-bbbb-4ccc-8ddd-123456789012 and PRJ-11111111-2222-4333-8444-555555555555",
            "HST-11111111-2222-4333-8444-555555555555",
            "INV-2026-0001234",
            "REF-2026-9876543210",
            "2026-9876543210-01",
            "9876543210-01",
            "1298765432-1234-4234-8234-987654321098",
            "commit 3f2a9c1e1234567890abcdef1234567890abcdef",
            "v1234567890abc",
            "x9876543210",
            "9876543210x",
            "software-engineer-2",
            // A longer row written with dots or slashes is an address or a version, whatever
            // its parts look like.
            "203.0.113.77",
            "v1.98765.43210",
            "98765.43210.5",
            "/2026/98765/43210/",
        ];
        let certificate_numbers = [
            "OLENTRA-0b1e2f3a-4567-4901-a345-678901234567",
            "OLENTRA-98765432-1234-4234-8234-987654321098",
            "Certificate OLENTRA-91987654-3210-4321-8765-919876543210 is valid",
        ];
        for text in amounts
            .iter()
            .chain(&ranges)
            .chain(&education)
            .chain(&years_dates_and_times)
            .chain(&ids)
            .chain(&certificate_numbers)
        {
            assert_eq!(scrubbed(text), *text);
            assert!(
                matches!(Scrub::masking_phones().text(text), Cow::Borrowed(_)),
                "{text}"
            );
        }
    }

    /// Text made of what the phone rules look at, in every order: digits in groups of every
    /// length and of two scripts, the separators, signs, brackets, letters and labels, and
    /// characters of two and three bytes. The same texts every run.
    fn noisy_texts(count: usize) -> Vec<String> {
        const PIECES: [&str; 37] = [
            "9",
            "8",
            "0",
            "1",
            "91",
            "00",
            "987",
            "654",
            "6543",
            "3210",
            "98765",
            "43210",
            "9876543210",
            "2026",
            "12",
            "९८७६५",
            "४३२१०",
            " ",
            " ",
            "-",
            "-",
            "(",
            ")",
            "+",
            ".",
            ",",
            "/",
            "_",
            "\t",
            "a",
            "Z",
            "Ph",
            "no",
            "\u{a0}",
            "\u{2013}",
            "\u{2014}",
            "न",
        ];
        let mut state: u64 = 0x2545_F491_4F6C_DD1D;
        let mut next = move |below: usize| {
            // A linear congruential generator: enough to mix the pieces.
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            usize::try_from(state >> 33).unwrap() % below
        };
        (0..count)
            .map(|_| {
                let pieces = 1 + next(14);
                (0..pieces).map(|_| PIECES[next(PIECES.len())]).collect()
            })
            .collect()
    }

    #[test]
    fn masking_any_text_only_replaces_numbers_and_changes_nothing_twice() {
        let is_digit =
            |character: char| character.is_ascii_digit() || ascii_digit_of(character).is_some();
        let part_of_a_number = |character: char| {
            is_digit(character)
                || matches!(
                    character,
                    ' ' | '-'
                        | '('
                        | ')'
                        | '+'
                        | '.'
                        | '/'
                        | '_'
                        | '\t'
                        | '\u{a0}'
                        | '\u{2013}'
                        | '\u{2014}'
                )
        };
        let mut masked_some = 0;
        for text in noisy_texts(60_000) {
            let once = scrubbed(&text);
            assert_eq!(
                scrubbed(&once),
                once,
                "not settled after one pass: {text:?}"
            );
            if once != text {
                masked_some += 1;
            }
            // Everything that is not part of a number is still there, in its order.
            let rest = |text: &str| -> String {
                text.replace(PHONE_REMOVED, "")
                    .chars()
                    .filter(|character| !part_of_a_number(*character))
                    .collect()
            };
            assert_eq!(rest(&once), rest(&text), "{text:?} became {once:?}");
            // And what was taken out held a number of at least eight digits each time.
            let marks = once.matches(PHONE_REMOVED).count();
            let digits = |text: &str| {
                text.chars()
                    .filter(|character| is_digit(*character))
                    .count()
            };
            assert!(
                digits(&text) >= digits(&once) + marks * PHONE_MIN_DIGITS,
                "{text:?} became {once:?}"
            );
        }
        assert!(
            masked_some > 1_000,
            "the texts hold phone numbers: {masked_some}"
        );
    }

    /// Numbers with as many digits as a phone number that none of the three shapes covers. They
    /// were masked before the rule was narrowed, and are written down here so that the choice
    /// stays visible.
    #[test]
    fn numbers_outside_the_three_shapes_are_left_alone() {
        for text in [
            // A landline without brackets and without a +.
            "022 2345 6789",
            "011-2345-6789",
            // Written with dots, but not a mobile number in two fives or three, three and four.
            "415.555.0132",
            "9876.543.210",
            "98.76.54.32.10",
            "987.654/3210",
            // Ten digits that do not start with 6 to 9.
            "1234567890",
            "5123456789",
            "12345.67890",
            // One digit more or less than a mobile number, such as a meeting id.
            "98765432101",
            "987654321",
            "123456789",
            "12345 6789",
            // Long personal numbers.
            "1234 5678 9012",
            "4111 1111 1111 1111",
            // A country code glued to half a number, and groups of one digit.
            "9198765-43210",
            "9 8 7 6 5 4 3 2 1 0",
            // An area code that is not in brackets of its own, or too little behind it.
            "(2024-25) 123456",
            "(85) 90 2024",
            "(022) 2345",
            // A bracket that opens inside the ten digits.
            "98765 (43210)",
            // Too short, or too long, behind a + or 00.
            "+91 98765",
            "+1234567",
            "+1234567890123456",
            "0012345",
            "000123456789",
            // A + that is glued to a digit is a sum, not a sign.
            "10+2 2019-2021",
            "5+919876543",
        ] {
            assert_eq!(scrubbed(text), text);
        }
    }

    #[test]
    fn the_digits_of_other_scripts_are_read_like_ascii_digits() {
        for (zero, name) in DIGIT_ZEROS.iter().zip([
            "Arabic-Indic",
            "Eastern Arabic-Indic",
            "Devanagari",
            "Bengali",
            "Gurmukhi",
            "Gujarati",
            "Odia",
            "Tamil",
            "Telugu",
            "Kannada",
            "Malayalam",
            "full-width",
        ]) {
            let digit = |value: u32| char::from_u32(u32::from(*zero) + value).unwrap();
            assert_eq!(ascii_digit_of(digit(0)), Some(b'0'), "{name}");
            assert_eq!(ascii_digit_of(digit(9)), Some(b'9'), "{name}");
            let number: String = [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]
                .into_iter()
                .map(digit)
                .collect();
            assert_eq!(
                scrubbed(&format!("न {number} x")),
                format!("न {PHONE_REMOVED} x"),
                "{name}"
            );
        }
        // The ASCII digits themselves, letters, and what stands next to a row of digits.
        for other in ['0', '9', 'a', 'न', '\u{0965}', '\u{0970}', '½', '²'] {
            assert_eq!(ascii_digit_of(other), None, "{other:?}");
        }
        assert_eq!(with_ascii_digits("no such digit: 123 न").map(|_| ()), None);
        let (bytes, origin) = with_ascii_digits("न९x").unwrap();
        assert_eq!(bytes, "न9x".as_bytes());
        assert_eq!(origin, [0, 1, 2, 3, 6, 7], "each byte, and the end");
    }

    #[test]
    fn links_only_keeps_numbers_and_still_removes_links_and_access_details() {
        let keep = Scrub::links_only();
        assert_eq!(keep.text("+91 98765 43210"), "+91 98765 43210");
        assert_eq!(
            keep.text("Call +91 98765 43210 or https://zoom.us/j/98765432101"),
            format!("Call +91 98765 43210 or {LINK_REMOVED}")
        );
        assert_eq!(
            keep.text("+91 98765 43210, meeting id 987 6543 2101"),
            format!("+91 98765 43210, meeting id {ACCESS_REMOVED}")
        );
    }

    #[test]
    fn scrubbing_twice_changes_nothing_more() {
        for text in [
            "Call +91 98765 43210 or join https://zoom.us/j/98765432101?pwd=abc now",
            "https://example.com/a?token=abc and 9876543210",
            "Zoom Meeting ID: 987 6543 2101, Passcode: 482913, Ph9876543210",
            "nothing to remove here",
        ] {
            let once = scrubbed(text);
            assert_eq!(scrubbed(&once), once);
        }
        for link in WRAPPED_LINKS {
            let once = scrubbed(&format!("see {link}, call 98765.43210"));
            assert_eq!(once, format!("see {LINK_REMOVED} call {PHONE_REMOVED}"));
            assert_eq!(scrubbed(&once), once);
        }
    }

    /// Text made of what the link rules, the label rules and the cut look at, in every order.
    /// The same texts every run.
    fn linky_texts(count: usize) -> Vec<String> {
        const PIECES: [&str; 44] = [
            "https://",
            "zoom.us",
            "t.me",
            "T.Me",
            "meet.google.com",
            "discord.com/invite",
            "slack.com/join/shared_invite",
            "example.com",
            "acme.webex.com.au",
            "/j/",
            "/",
            "?pwd=",
            "&token=",
            "?rlkey=",
            "#x_key=",
            "=",
            "%2F",
            "%3A",
            "%2E",
            "%3D",
            "%3F",
            "%25",
            "%",
            "2F",
            "abc",
            "123",
            "9876543210",
            "987 6543 2101",
            "@",
            "asha",
            "Dr.",
            "Meeting ID:",
            "meeting id",
            "Passcode:",
            "password",
            "aB3xYz",
            " ",
            " ",
            ".",
            ",",
            "(",
            ")",
            "…",
            "न",
        ];
        let mut state: u64 = 0x9E37_79B9_7F4A_7C15;
        let mut next = move |below: usize| {
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            usize::try_from(state >> 33).unwrap() % below
        };
        (0..count)
            .map(|_| {
                let pieces = 1 + next(12);
                (0..pieces).map(|_| PIECES[next(PIECES.len())]).collect()
            })
            .collect()
    }

    #[test]
    fn whatever_the_text_what_the_scrub_leaves_passes_the_tripwire_and_stays_as_it_is() {
        let scrub = Scrub::masking_phones();
        let mut removed_some = 0;
        for (number, text) in linky_texts(15_000).into_iter().enumerate() {
            let once = scrubbed(&text);
            assert!(
                !holds_removed_link(&once),
                "a link is left in {once:?}, made from {text:?}"
            );
            assert_eq!(scrubbed(&once), once, "not settled: {text:?}");
            if once != text {
                removed_some += 1;
            }
            // Cut at any length, the same holds: no cut leaves something that reads as a link,
            // and what a field shows is what the scrub of the whole answer leaves alone.
            let cut = scrub.text_cut(&text, 1 + number % 40);
            assert!(
                !holds_removed_link(&cut),
                "a link is left in {cut:?}, cut from {text:?}"
            );
            assert_eq!(scrubbed(&cut), cut, "not settled: {text:?}");
            let mut answer = json!({ "bio": text, "email": text, "application_id": text });
            scrub.value(&mut answer);
            assert_eq!(tripwire(&answer), Ok(()), "{text:?}");
        }
        assert!(removed_some > 2_000, "the texts hold links: {removed_some}");
    }

    #[test]
    fn a_text_is_scrubbed_before_it_is_cut() {
        let scrub = Scrub::masking_phones();
        // Cut first, the number would lose its last digits and no longer be recognised.
        let text = "Reach me on 9876543210 any time";
        assert_eq!(
            scrub.text_cut(text, 17),
            format!("Reach me on [phon{}", shape::CUT_MARKER)
        );
        assert!(!scrub.text_cut(text, 17).contains("98765"));
        let link = "Notes https://zoom.us/j/98765432101?pwd=abc end";
        assert!(!scrub.text_cut(link, 20).contains("zoom"));
        assert_eq!(scrub.text_cut("short", 20), "short");
    }

    #[test]
    fn a_cut_that_makes_a_text_read_like_a_link_is_looked_at_again() {
        let scrub = Scrub::masking_phones();
        // Neither is a link, and both stay as they are when they are whole.
        for (text, cut_at, cut) in [
            (
                "Reviewed with Dr. T.Mehta of the design team",
                22,
                format!("Reviewed with Dr. {LINK_REMOVED}{}", shape::CUT_MARKER),
            ),
            (
                "Partner site: acme.webex.com.au, since 2024",
                28,
                format!("Partner site: {LINK_REMOVED}{}", shape::CUT_MARKER),
            ),
        ] {
            assert_eq!(scrubbed(text), text);
            assert_eq!(scrub.text_cut(text, 200), text);
            let shortened = scrub.text_cut(text, cut_at);
            assert_eq!(shortened, cut, "{text}");
            assert!(!holds_removed_link(&shortened), "{shortened}");
            // And the scrub of a whole answer leaves it as it is.
            assert_eq!(scrubbed(&shortened), shortened);
        }
        // The same at the length that bounds a text nobody cut.
        let long = format!(
            "{}Dr. T.Mehta {}",
            "x".repeat(LONGEST_TEXT_CHARS - "Dr. T.Me".len()),
            "y".repeat(100)
        );
        let mut answer = json!({ "bio": long });
        scrub.value(&mut answer);
        let bio = answer["bio"].as_str().unwrap();
        assert!(
            bio.ends_with(&format!("xDr. {LINK_REMOVED}{}", shape::CUT_MARKER)),
            "{}",
            bio.chars().rev().take(40).collect::<String>()
        );
        assert_eq!(tripwire(&answer), Ok(()));
    }

    #[test]
    fn every_string_of_an_answer_is_scrubbed() {
        let mut answer = json!({
            "rows": [
                { "name": "Asha", "bio": "Call 9876543210", "links": ["https://zoom.us/j/1", "https://example.com"] },
                { "name": "Ravi", "note": { "text": "invite: https://join.slack.com/t/x/shared_invite/zt-1" } }
            ],
            "count": 2,
            "ok": true,
            "nothing": null,
            "https://t.me/x": "a key made of data"
        });
        Scrub::masking_phones().value(&mut answer);
        assert_eq!(
            answer,
            json!({
                "rows": [
                    { "name": "Asha", "bio": format!("Call {PHONE_REMOVED}"), "links": [LINK_REMOVED, "https://example.com"] },
                    { "name": "Ravi", "note": { "text": format!("invite: {LINK_REMOVED}") } }
                ],
                "count": 2,
                "ok": true,
                "nothing": null,
                LINK_REMOVED: "a key made of data"
            })
        );
        assert_eq!(tripwire(&answer), Ok(()));
    }

    #[test]
    fn an_id_keeps_its_digits_but_only_under_an_id_key() {
        let mut answer = json!({
            "id": "9876543210",
            "application_id": "OL-9876543210",
            "team_ids": ["TEAM-9876543210", "9876543210"],
            "note": "OL-9876543210 called 9876543210",
            "contact_id": "call 9876543210",
            "other": "9876543210"
        });
        Scrub::masking_phones().value(&mut answer);
        assert_eq!(
            answer,
            json!({
                "id": "9876543210",
                "application_id": "OL-9876543210",
                "team_ids": ["TEAM-9876543210", "9876543210"],
                // Outside an id field, ten such digits are taken for a phone number, whatever
                // stands in front of them. The ids this system makes hold a UUID and are not
                // touched anywhere.
                "note": format!("OL-{PHONE_REMOVED} called {PHONE_REMOVED}"),
                "contact_id": format!("call {PHONE_REMOVED}"),
                "other": PHONE_REMOVED
            })
        );
        // A link is removed wherever it stands.
        let mut answer = json!({ "application_id": "https://zoom.us/j/1" });
        Scrub::links_only().value(&mut answer);
        assert_eq!(answer, json!({ "application_id": LINK_REMOVED }));
    }

    #[test]
    fn an_id_field_is_passed_on_unless_it_does_not_hold_an_id() {
        let scrub = Scrub::masking_phones();
        for id in [
            "OL-0b1e2f3a-4567-4901-a345-678901234567",
            "OL-9876543210",
            "9876543210",
            "software-engineer",
            "TEAM_1",
        ] {
            assert_eq!(scrub.id(id), id);
        }
        assert_eq!(scrub.id("call 9876543210"), format!("call {PHONE_REMOVED}"));
        assert_eq!(scrub.id("https://zoom.us/j/1"), LINK_REMOVED);
        assert_eq!(scrub.id(""), "");
        assert!(scrub.id(&"x".repeat(500)).ends_with(shape::CUT_MARKER));
    }

    #[test]
    fn a_forgotten_long_text_is_still_bounded() {
        let long = "म".repeat(LONGEST_TEXT_CHARS + 500);
        let mut answer = json!({ "body": long, "short": "म".repeat(10) });
        Scrub::masking_phones().value(&mut answer);
        let body = answer["body"].as_str().unwrap();
        assert!(body.ends_with(shape::CUT_MARKER));
        assert_eq!(
            body.chars().count(),
            LONGEST_TEXT_CHARS + shape::CUT_MARKER.chars().count()
        );
        assert_eq!(answer["short"].as_str().unwrap().chars().count(), 10);
    }

    // ---- the tripwire ----

    #[test]
    fn the_tripwire_stops_a_never_name_in_any_spelling() {
        for name in NEVER_NAMES {
            assert!(is_never_name(name), "{name}");
            let tripped = tripwire(&json!({ "rows": [{ "deep": { name: "x" } }] })).unwrap_err();
            assert_eq!(tripped.why, "never-name");
            assert_eq!(tripped.field, name);
        }
        for spelled in [
            "ip_address",
            "IP_ADDRESS",
            "user_agent",
            "typed_name",
            "resume_attachment_id",
            "attachment_id",
            "file_id",
            "cover_image_id",
            "zoom_meeting_id",
            "join_url",
            "start_url",
            "host_email",
            "meeting_url",
            "invite_link",
            "invite-link",
            "token_hash",
            "claim_hash",
            "password_hash",
            "session_version",
            "signed_from",
            "account_id",
            "reviewer_account_id",
            "actor_id",
            "IP",
        ] {
            assert!(is_never_name(spelled), "{spelled}");
            assert!(tripwire(&json!({ spelled: 1 })).is_err(), "{spelled}");
        }
        // Names that only contain a never-name are fine.
        for fine in [
            "tip",
            "description",
            "zip",
            "application_id",
            "assignment_copy_id",
            "has_resume",
            "expires_at",
            "host",
            "email",
            "meeting",
            "accounts",
        ] {
            assert!(!is_never_name(fine), "{fine}");
            assert_eq!(tripwire(&json!({ fine: "x" })), Ok(()), "{fine}");
        }
    }

    #[test]
    fn the_tripwire_stops_a_name_that_is_built_like_a_never_name() {
        // What a tool might call such a field on its own, in any way of writing a name.
        for built in [
            // Addresses of machines and browsers.
            "ip_addr",
            "client_ip",
            "last_ip_seen",
            "clientIP",
            "IPAddress",
            "ips",
            "user_agent_string",
            "lastUserAgent",
            "useragent",
            // Links into a meeting, and signed links.
            "join_link",
            "joinLink",
            "host_link",
            "host_url",
            "start_link",
            "meeting_link",
            "zoom_link",
            "zoom_url",
            "invite_url",
            "signed_url",
            "signed_urls",
            "meeting_join_url",
            // Hashes and secrets.
            "hash",
            "key_hash",
            "commit_hash",
            "hashes",
            "invite_token",
            "token",
            "client_secret",
            "password",
            "meeting_passcode",
            // Ids of accounts, files, images and meetings.
            "meeting_id",
            "mentor_account_id",
            "account_ids",
            "accountIds",
            "file_ids",
            "attachment_ids",
            "image_id",
            "media_ids",
            "Meeting ID",
        ] {
            assert!(is_never_name(built), "{built}");
            let tripped = tripwire(&json!({ "rows": [{ built: "x" }] })).unwrap_err();
            assert_eq!(tripped.why, "never-name", "{built}");
        }
        // Every name the tools of this server use, and names that only look alike.
        for fine in [
            "application_id",
            "assignment_copy_id",
            "document_id",
            "project_id",
            "role_id",
            "possible_duplicate_ids",
            "file_name",
            "file_type",
            "has_file",
            "has_resume",
            "email_delivery",
            "key",
            "scope",
            "expires_at",
            "token_count",
            "tokens_used",
            "hashtag",
            "secret_santa",
            "password_changed_on",
            "meeting",
            "meetings_held",
            "host",
            "hosts",
            "link",
            "links",
            "linkedin",
            "url",
            "video",
            "start_on",
            "joined_on",
            "invite",
            "tip",
            "zip",
            "ipa",
            "shipping",
            "agent",
            "user",
            "user_count",
            "interview",
            "id",
            "ids",
            "",
        ] {
            assert!(!is_never_name(fine), "{fine}");
        }
        assert_eq!(
            words("zoomMeetingId").collect::<Vec<_>>(),
            ["zoom", "Meeting", "Id"]
        );
        assert_eq!(
            words("client_IP-address.v2").collect::<Vec<_>>(),
            ["client", "IP", "address", "v2"]
        );
        assert_eq!(
            words("IPAddress HTTPServer").collect::<Vec<_>>(),
            ["IP", "Address", "HTTP", "Server"]
        );
        assert_eq!(words("__").count(), 0);
        assert_eq!(words("नाम_ip").collect::<Vec<_>>(), ["नाम", "ip"]);
    }

    #[test]
    fn the_tripwire_stops_a_link_that_was_not_scrubbed_and_names_only_the_field() {
        let leaked = json!({
            "applications": [{ "name": "Asha", "bio": "see https://zoom.us/j/98765432101?pwd=hunter2" }]
        });
        let tripped = tripwire(&leaked).unwrap_err();
        assert_eq!(
            tripped,
            Tripped {
                field: "bio".to_owned(),
                why: "link"
            }
        );
        let shown = format!("{tripped:?}");
        assert!(
            !shown.contains("zoom") && !shown.contains("hunter2"),
            "{shown}"
        );

        // In a list the field is the key the list stands under; at the top there is none.
        let in_list = tripwire(&json!({ "links": ["https://example.com", "https://t.me/x"] }));
        assert_eq!(in_list.unwrap_err().field, "links");
        assert_eq!(
            tripwire(&json!("https://discord.gg/x")).unwrap_err().field,
            "(top)"
        );
        // A link inside a link is found as well.
        for link in WRAPPED_LINKS {
            let wrapped = tripwire(&json!({ "bio": format!("see {link} now") }));
            assert_eq!(wrapped.unwrap_err().why, "link", "{link}");
        }

        // After the scrub the same answer passes.
        let mut cleaned = leaked;
        Scrub::masking_phones().value(&mut cleaned);
        assert_eq!(tripwire(&cleaned), Ok(()));
    }

    #[test]
    fn a_key_made_of_data_is_never_written_into_the_log() {
        // A key made of data is never logged as it is: not a piece of it, not its letters.
        let odd_key = tripwire(&json!({ "bio": { "see https://t.me/x now": 1 } })).unwrap_err();
        assert_eq!(odd_key.field, "bio");
        for data in [
            "9876543210 <asha@example.com>",
            "Asha Verma",
            "Asha",
            "asha.verma@example.com",
            "9876543210",
            "React",
            "नाम",
            "a".repeat(41).as_str(),
            "",
        ] {
            let tripped = tripwire(&json!({ data: "https://t.me/x" })).unwrap_err();
            assert_eq!(tripped.field, NOT_A_FIELD_NAME, "{data:?}");
            assert_eq!(tripped.why, "link");
        }
        // The same when the key itself trips the wire.
        for data in ["Client IP of Asha", "IP 203.0.113.7", "asha's password"] {
            let tripped = tripwire(&json!({ data: 1 })).unwrap_err();
            assert_eq!(
                (tripped.field.as_str(), tripped.why),
                (NOT_A_FIELD_NAME, "never-name"),
                "{data:?}"
            );
        }
        // This server's own names, and the staff API's, are logged: that is what they are for.
        for own in ["bio", "applicant_notes", "ip_address", "ipAddress", "(top)"] {
            assert_eq!(loggable(own), own);
        }
    }

    #[test]
    fn the_tripwire_lets_an_ordinary_answer_through() {
        let answer = json!({
            "applications": [{
                "application_id": "OL-0b1e2f3a-4567-4901-a345-678901234567",
                "name": "Asha Verma",
                "email": "asha.verma@example.com",
                "skills": ["React", "Go"],
                "ai_score": 8.5,
                "has_resume": true,
                "video": "[link removed: files.example.com]"
            }],
            "page": { "page": 1, "page_size": 20, "total": 1, "has_more": false },
            "scope": { "batch": "Batch 2", "test_mode": false },
            "truncated": false
        });
        assert_eq!(tripwire(&answer), Ok(()));
    }
}
