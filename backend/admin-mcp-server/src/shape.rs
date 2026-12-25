//! Shaping: the small pieces every tool uses to turn a staff API reply into its own answer.
//!
//! - [`keep!`] and [`lenient`]: read a reply into a struct that lists exactly the fields a tool
//!   keeps. A field that is not in the struct cannot leak, and a field with an unexpected type is
//!   read as absent instead of failing the whole tool.
//! - [`Nullable`]: for the few fields where `null` is an answer of its own ("there is none") and
//!   must not be taken for a field that is missing.
//! - [`Both`]: one reply read into two keep-list structs.
//! - [`shown!`]: one part of an answer, written with only the fields there is something to say
//!   about.
//! - [`cut`]: shorten a text on a character boundary and say that it was cut.
//! - [`Page`]: the paging block of a reply.
//! - [`rows_that_fit`], [`TARGET_BYTES`] and [`HARD_CAP_BYTES`]: the byte budget of one answer.
//! - [`Day`], [`portal_instant`], [`in_india_time`] and [`has_passed`]: calendar days and moments
//!   in India time.
//!
//! Removing links and phone numbers from the kept text is the next step, in [`crate::scrub`].

use std::{borrow::Cow, collections::BTreeMap, fmt, marker::PhantomData};

use serde::{
    Deserialize, Deserializer, Serialize, Serializer,
    de::{
        DeserializeSeed, IgnoredAny, MapAccess, SeqAccess, Visitor, value::MapAccessDeserializer,
    },
};
use serde_json::Value;

// ---------------------------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------------------------

/// What follows a text that was cut short.
pub const CUT_MARKER: &str = "… [cut]";

/// At most the first `max_chars` characters of `text`. When something was left out, the kept
/// part ends with [`CUT_MARKER`], so a reader can tell a cut text from a short one.
///
/// The cut is made between characters, never inside one: text in any script, and emoji, stay
/// valid. Scrub a text before cutting it (see [`crate::scrub::Scrub::text_cut`]); cutting first
/// could leave half a link or half a phone number behind.
pub fn cut(text: &str, max_chars: usize) -> Cow<'_, str> {
    match text.char_indices().nth(max_chars) {
        None => Cow::Borrowed(text),
        Some((end, _)) => {
            // `end` is where a character starts, so this never fails; the fallback keeps the
            // function total without a panic.
            let kept = text.get(..end).unwrap_or(text).trim_end();
            Cow::Owned(format!("{kept}{CUT_MARKER}"))
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Reading a reply leniently
// ---------------------------------------------------------------------------------------------

/// A value that can be read from JSON without ever failing on the wrong type.
///
/// Each method is asked "here is a JSON value of this kind: is it you?" and answers `None` when
/// it is not. The defaults answer `None` to everything, so an implementation only names the
/// kinds it accepts. Implemented for `String`, `bool`, `i64`, `u64`, `f64`, `Vec<T>`,
/// `BTreeMap<String, T>`, [`Nullable<T>`] and, through [`keep!`], for every keep-list struct.
pub trait Tolerant: Sized {
    /// JSON `null`. Absent for every type but [`Nullable`].
    fn from_null() -> Option<Self> {
        None
    }
    fn from_bool(_value: bool) -> Option<Self> {
        None
    }
    fn from_i64(_value: i64) -> Option<Self> {
        None
    }
    fn from_u64(_value: u64) -> Option<Self> {
        None
    }
    fn from_f64(_value: f64) -> Option<Self> {
        None
    }
    fn from_text(_value: &str) -> Option<Self> {
        None
    }
    /// A JSON array. An implementation that does not want one must still read past it.
    fn from_list<'de, A: SeqAccess<'de>>(mut list: A) -> Result<Option<Self>, A::Error> {
        while list.next_element::<IgnoredAny>()?.is_some() {}
        Ok(None)
    }
    /// A JSON object. An implementation that does not want one must still read past it.
    fn from_object<'de, A: MapAccess<'de>>(mut object: A) -> Result<Option<Self>, A::Error> {
        while object.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
        Ok(None)
    }
}

/// Reads any JSON value as `Some(T)` when it has the type `T` expects and as `None` otherwise.
/// It only fails when the JSON itself is broken.
///
/// This is the one helper behind every field of a keep-list struct. [`keep!`] writes the
/// attribute for you; by hand it is
/// `#[serde(default, deserialize_with = "crate::shape::lenient")] field: Option<T>`.
pub fn lenient<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Tolerant,
{
    deserializer.deserialize_any(Reader(PhantomData))
}

/// For the top of a reply that is not an object, for example a method that answers with a bare
/// list: `ctx.call::<Lenient<Vec<Row>>>(..)`. `Lenient(None)` means the reply was something else.
pub struct Lenient<T>(pub Option<T>);

impl<'de, T: Tolerant> Deserialize<'de> for Lenient<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        lenient(deserializer).map(Lenient)
    }
}

/// A keep-list struct, read from the fields of one JSON object. [`keep!`] implements it; nothing
/// else needs to.
pub trait FromFields: Sized {
    fn from_fields<'de, D: Deserializer<'de>>(fields: D) -> Result<Self, D::Error>;
}

/// Reads a keep-list struct where it is a field of another one: an object is read, anything
/// else is absent. Used by the code [`keep!`] writes.
pub fn read_object<'de, A, T>(object: A) -> Result<Option<T>, A::Error>
where
    A: MapAccess<'de>,
    T: FromFields,
{
    T::from_fields(MapAccessDeserializer::new(object)).map(Some)
}

/// Reads a keep-list struct where it is the whole reply: it has to be a JSON object. A list or
/// a `null` there is not "a reply with every field absent"; it is a reply this server does not
/// understand, and reading it must fail. Used by the code [`keep!`] writes.
pub fn object_only<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: FromFields,
{
    struct ObjectOnly<T>(PhantomData<T>);

    impl<'de, T: FromFields> Visitor<'de> for ObjectOnly<T> {
        type Value = T;

        fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
            formatter.write_str("a JSON object")
        }

        fn visit_map<A: MapAccess<'de>>(self, object: A) -> Result<T, A::Error> {
            T::from_fields(MapAccessDeserializer::new(object))
        }
    }

    deserializer.deserialize_map(ObjectOnly(PhantomData))
}

/// Visits one JSON value and asks `T` whether it wants it.
struct Reader<T>(PhantomData<T>);

impl<'de, T: Tolerant> DeserializeSeed<'de> for Reader<T> {
    type Value = Option<T>;

    fn deserialize<D: Deserializer<'de>>(self, deserializer: D) -> Result<Self::Value, D::Error> {
        deserializer.deserialize_any(self)
    }
}

impl<'de, T: Tolerant> Visitor<'de> for Reader<T> {
    type Value = Option<T>;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("any JSON value")
    }

    fn visit_bool<E>(self, value: bool) -> Result<Self::Value, E> {
        Ok(T::from_bool(value))
    }
    fn visit_i64<E>(self, value: i64) -> Result<Self::Value, E> {
        Ok(T::from_i64(value))
    }
    fn visit_u64<E>(self, value: u64) -> Result<Self::Value, E> {
        Ok(T::from_u64(value))
    }
    fn visit_i128<E>(self, _value: i128) -> Result<Self::Value, E> {
        Ok(None)
    }
    fn visit_u128<E>(self, _value: u128) -> Result<Self::Value, E> {
        Ok(None)
    }
    fn visit_f64<E>(self, value: f64) -> Result<Self::Value, E> {
        Ok(T::from_f64(value))
    }
    fn visit_str<E>(self, value: &str) -> Result<Self::Value, E> {
        Ok(T::from_text(value))
    }
    fn visit_bytes<E>(self, _value: &[u8]) -> Result<Self::Value, E> {
        Ok(None)
    }
    fn visit_none<E>(self) -> Result<Self::Value, E> {
        Ok(T::from_null())
    }
    fn visit_unit<E>(self) -> Result<Self::Value, E> {
        Ok(T::from_null())
    }
    fn visit_some<D: Deserializer<'de>>(self, deserializer: D) -> Result<Self::Value, D::Error> {
        deserializer.deserialize_any(self)
    }
    fn visit_newtype_struct<D: Deserializer<'de>>(
        self,
        deserializer: D,
    ) -> Result<Self::Value, D::Error> {
        deserializer.deserialize_any(self)
    }
    fn visit_seq<A: SeqAccess<'de>>(self, list: A) -> Result<Self::Value, A::Error> {
        T::from_list(list)
    }
    fn visit_map<A: MapAccess<'de>>(self, object: A) -> Result<Self::Value, A::Error> {
        T::from_object(object)
    }
}

impl Tolerant for String {
    fn from_text(value: &str) -> Option<Self> {
        Some(value.to_owned())
    }
}

impl Tolerant for bool {
    fn from_bool(value: bool) -> Option<Self> {
        Some(value)
    }
}

/// Whole numbers only: `3` and `3.0` are read, `3.5` is not.
impl Tolerant for i64 {
    fn from_i64(value: i64) -> Option<Self> {
        Some(value)
    }
    fn from_u64(value: u64) -> Option<Self> {
        i64::try_from(value).ok()
    }
    fn from_f64(value: f64) -> Option<Self> {
        whole(value).and_then(|whole| i64::try_from(whole).ok())
    }
}

/// Whole numbers from zero up: counts, totals, page numbers.
impl Tolerant for u64 {
    fn from_i64(value: i64) -> Option<Self> {
        u64::try_from(value).ok()
    }
    fn from_u64(value: u64) -> Option<Self> {
        Some(value)
    }
    fn from_f64(value: f64) -> Option<Self> {
        whole(value).and_then(|whole| u64::try_from(whole).ok())
    }
}

/// Any finite number: scores and averages.
impl Tolerant for f64 {
    // Counts and scores are far below 2^53, up to where these two conversions are exact.
    fn from_i64(value: i64) -> Option<Self> {
        Some(value as f64)
    }
    fn from_u64(value: u64) -> Option<Self> {
        Some(value as f64)
    }
    fn from_f64(value: f64) -> Option<Self> {
        value.is_finite().then_some(value)
    }
}

/// `value` as an integer when it has no fraction and is small enough to be exact.
fn whole(value: f64) -> Option<i128> {
    const EXACT: f64 = 9_007_199_254_740_992.0; // 2^53
    let exact = value.is_finite() && value.fract() == 0.0 && value.abs() <= EXACT;
    // When `exact`, the cast loses nothing: the value is whole and within ±2^53. (A cast from a
    // float never panics; a value that is not exact is simply not used.)
    exact.then_some(value as i128)
}

/// A list keeps the items that have the right type and skips the others.
impl<T: Tolerant> Tolerant for Vec<T> {
    fn from_list<'de, A: SeqAccess<'de>>(mut list: A) -> Result<Option<Self>, A::Error> {
        let mut kept = Vec::with_capacity(list.size_hint().unwrap_or(0).min(256));
        while let Some(item) = list.next_element_seed(Reader::<T>(PhantomData))? {
            kept.extend(item);
        }
        Ok(Some(kept))
    }
}

/// An object used as a map from a name to a value, for example counts by status.
impl<T: Tolerant> Tolerant for BTreeMap<String, T> {
    fn from_object<'de, A: MapAccess<'de>>(mut object: A) -> Result<Option<Self>, A::Error> {
        let mut kept = BTreeMap::new();
        while let Some(name) = object.next_key::<String>()? {
            if let Some(value) = object.next_value_seed(Reader::<T>(PhantomData))? {
                kept.insert(name, value);
            }
        }
        Ok(Some(kept))
    }
}

/// A field in which the staff API writes `null` to say "there is none": no offer has been made,
/// no resume is on file.
///
/// Every other field reads `null` as absent, and absent must never be shown as "none" (a field
/// that went missing is not an answer). Declared as `offer: Nullable<Offer>` in a keep-list, the
/// field has three readings: `Some(Nullable::Value(..))` when it is there, `Some(Nullable::Null)`
/// when the staff API said there is none, and `None` when the field is missing or has another
/// type, which a tool reports as a reply it could not read.
pub enum Nullable<T> {
    /// The staff API wrote `null`.
    Null,
    Value(T),
}

impl<T> Nullable<T> {
    /// The value, when there is one.
    pub fn value(self) -> Option<T> {
        match self {
            Self::Null => None,
            Self::Value(value) => Some(value),
        }
    }
}

impl<T: Tolerant> Tolerant for Nullable<T> {
    fn from_null() -> Option<Self> {
        Some(Self::Null)
    }
    fn from_bool(value: bool) -> Option<Self> {
        T::from_bool(value).map(Self::Value)
    }
    fn from_i64(value: i64) -> Option<Self> {
        T::from_i64(value).map(Self::Value)
    }
    fn from_u64(value: u64) -> Option<Self> {
        T::from_u64(value).map(Self::Value)
    }
    fn from_f64(value: f64) -> Option<Self> {
        T::from_f64(value).map(Self::Value)
    }
    fn from_text(value: &str) -> Option<Self> {
        T::from_text(value).map(Self::Value)
    }
    fn from_list<'de, A: SeqAccess<'de>>(list: A) -> Result<Option<Self>, A::Error> {
        Ok(T::from_list(list)?.map(Self::Value))
    }
    fn from_object<'de, A: MapAccess<'de>>(object: A) -> Result<Option<Self>, A::Error> {
        Ok(T::from_object(object)?.map(Self::Value))
    }
}

/// One reply read into two keep-list structs: `ctx.call::<Both<Row, Extras>>(..)`.
///
/// For a tool about one record that shares its row struct with a list tool and reads a few more
/// fields of the same object. Each struct still lists only its own fields, so the list tool's
/// struct does not grow fields a list must never show. The reply is read twice from the same
/// text; nothing of it is kept beyond the two structs.
pub struct Both<A, B>(pub A, pub B);

impl<'de, A, B> Deserialize<'de> for Both<A, B>
where
    A: serde::de::DeserializeOwned,
    B: serde::de::DeserializeOwned,
{
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        use serde::de::Error as _;

        let raw = Box::<serde_json::value::RawValue>::deserialize(deserializer)?;
        // The parser's own message can quote the value it tripped over, so it is not passed on.
        let unreadable = |_| D::Error::custom("a reply this server could not read");
        let first = serde_json::from_str::<A>(raw.get()).map_err(unreadable)?;
        let second = serde_json::from_str::<B>(raw.get()).map_err(unreadable)?;
        Ok(Self(first, second))
    }
}

/// Declares a keep-list struct: the fields of one staff API object that a tool reads.
///
/// ```text
/// crate::shape::keep! {
///     /// One row of `application.list`.
///     pub struct ApplicationRow {
///         pub id: String,
///         pub name: String,
///         pub ai_score: f64,          // read from "aiScore"
///         pub skills: Vec<String>,
///         pub offer_reminder: OfferReminder,   // another keep-list struct
///     }
/// }
/// ```
///
/// Every field becomes an `Option`: `None` when the reply has no such field, when it is `null`,
/// and when it has another type than the one written here. JSON names are the camelCase form of
/// the Rust names; write `#[serde(rename = "...")]` on a field whose name differs. Fields that
/// are not listed are skipped without being stored, which is how the keep-list keeps things out.
///
/// The struct has no `Debug` on purpose: it holds personal data and must not end up in a log.
///
/// A field a tool cannot do without (the list of rows, a total) is still an `Option` here. Check
/// it with `common::required(..)?` rather than treating "absent" as "empty".
///
/// As the whole of a reply the struct must be a JSON object: reading a list or `null` into it
/// fails, and the tool call ends with `UPSTREAM_ERROR`. As a field of another keep-list struct
/// it is lenient like every other field.
macro_rules! keep {
    (
        $(#[$meta:meta])*
        $vis:vis struct $name:ident {
            $(
                $(#[$field_meta:meta])*
                $field_vis:vis $field:ident : $kind:ty
            ),* $(,)?
        }
    ) => {
        $(#[$meta])*
        // `remote = "Self"` makes the derive write a plain function, `Self::deserialize`, and
        // not the trait: serde's own reading of a struct also accepts a JSON list, field by
        // field in order. The trait is written below and takes an object only.
        #[derive(Default, ::serde::Deserialize)]
        #[serde(default, rename_all = "camelCase", remote = "Self")]
        $vis struct $name {
            $(
                $(#[$field_meta])*
                #[serde(deserialize_with = "crate::shape::lenient")]
                $field_vis $field: ::core::option::Option<$kind>,
            )*
        }

        impl $crate::shape::FromFields for $name {
            fn from_fields<'de, D>(fields: D) -> ::core::result::Result<Self, D::Error>
            where
                D: ::serde::Deserializer<'de>,
            {
                // The function the derive wrote, not the trait method below.
                $name::deserialize(fields)
            }
        }

        impl<'de> ::serde::Deserialize<'de> for $name {
            fn deserialize<D>(deserializer: D) -> ::core::result::Result<Self, D::Error>
            where
                D: ::serde::Deserializer<'de>,
            {
                $crate::shape::object_only(deserializer)
            }
        }

        impl $crate::shape::Tolerant for $name {
            fn from_object<'de, A>(
                object: A,
            ) -> ::core::result::Result<::core::option::Option<Self>, A::Error>
            where
                A: ::serde::de::MapAccess<'de>,
            {
                $crate::shape::read_object(object)
            }
        }
    };
}
pub(crate) use keep;

/// Declares one part of an answer: a struct that is written as JSON with only the fields there
/// is something to say about.
///
/// ```text
/// crate::shape::shown! {
///     /// One entry of an application's timeline.
///     struct TimelineShown {
///         title: String,
///         date: String,
///         detail: String,
///     }
/// }
/// ```
///
/// It is the counterpart of [`keep!`]: every field becomes an `Option`, and a field that is
/// `None` is left out of the answer. So what the staff API did not send can only be left out;
/// it cannot come out as `null`, `false`, `0` or an empty text, which a reader would take for an
/// answer. A list that was sent empty is `Some(vec![])` and is written as `[]`: that is an
/// answer.
macro_rules! shown {
    (
        $(#[$meta:meta])*
        $vis:vis struct $name:ident {
            $(
                $(#[$field_meta:meta])*
                $field_vis:vis $field:ident : $kind:ty
            ),* $(,)?
        }
    ) => {
        $(#[$meta])*
        #[derive(Default, ::serde::Serialize)]
        $vis struct $name {
            $(
                $(#[$field_meta])*
                #[serde(skip_serializing_if = "::core::option::Option::is_none")]
                $field_vis $field: ::core::option::Option<$kind>,
            )*
        }
    };
}
pub(crate) use shown;

// ---------------------------------------------------------------------------------------------
// Paging and the byte budget
// ---------------------------------------------------------------------------------------------

/// The paging block of a reply: `{ "page", "page_size", "total", "has_more" }`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Page {
    /// The page that was asked for, counted from 1.
    pub page: u64,
    /// How many rows a full page holds.
    pub page_size: u64,
    /// How many rows match in all.
    pub total: u64,
    /// Whether there are rows after this page.
    pub has_more: bool,
}

impl Page {
    pub fn new(page: u64, page_size: u64, total: u64) -> Self {
        Self {
            page,
            page_size,
            total,
            has_more: page.saturating_mul(page_size) < total,
        }
    }
}

/// What an answer should stay under: about 6,000 tokens. Page sizes and text lengths are chosen
/// so that an ordinary answer does.
pub const TARGET_BYTES: usize = 24 * 1024;
/// What no answer may exceed. An answer that would is cut down to fit and says so
/// (`"truncated": true` and how to narrow the request).
pub const HARD_CAP_BYTES: usize = 48 * 1024;
const _: () = assert!(TARGET_BYTES < HARD_CAP_BYTES);

/// How many of `rows`, counted from the first, fit when everything else in the answer takes
/// `other_bytes` and the whole answer may take `budget` bytes of compact JSON.
pub fn rows_that_fit(rows: &[Value], other_bytes: usize, budget: usize) -> usize {
    let mut used = other_bytes;
    for (kept, row) in rows.iter().enumerate() {
        // One more byte for the comma between rows.
        used = used
            .saturating_add(compact_len(row))
            .saturating_add(usize::from(kept > 0));
        if used > budget {
            return kept;
        }
    }
    rows.len()
}

/// The size of `value` as compact JSON.
pub fn compact_len(value: &Value) -> usize {
    struct Count(usize);
    impl std::io::Write for Count {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0 = self.0.saturating_add(bytes.len());
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut count = Count(0);
    // Writing a `Value` into a counter cannot fail; if it ever did, "too big" is the safe answer.
    match serde_json::to_writer(&mut count, value) {
        Ok(()) => count.0,
        Err(_) => usize::MAX,
    }
}

// ---------------------------------------------------------------------------------------------
// Days in India time
// ---------------------------------------------------------------------------------------------

/// India time is UTC+05:30 all year (no daylight saving), so a fixed offset is exact.
const INDIA_OFFSET_SECONDS: i32 = 5 * 3600 + 30 * 60;

/// A calendar day, as the dashboard counts days: in India time.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Day(jiff::civil::Date);

impl Day {
    /// Reads exactly `YYYY-MM-DD` and only a day that exists (`2026-02-30` is refused).
    pub fn parse(text: &str) -> Option<Self> {
        let mut parts = text.split('-');
        let (year, month, day) = (parts.next()?, parts.next()?, parts.next()?);
        if parts.next().is_some() || year.len() != 4 || month.len() != 2 || day.len() != 2 {
            return None;
        }
        let digits = |part: &str| part.bytes().all(|byte| byte.is_ascii_digit());
        if !(digits(year) && digits(month) && digits(day)) {
            return None;
        }
        jiff::civil::Date::new(year.parse().ok()?, month.parse().ok()?, day.parse().ok()?)
            .ok()
            .map(Self)
    }

    /// Today in India, from this machine's clock. Prefer [`today`], which takes the staff API's
    /// own date so that both sides agree around midnight.
    pub fn now_in_india() -> Self {
        Self::at(jiff::Timestamp::now())
    }

    /// The India day that a moment written as an ISO timestamp with a zone falls on
    /// (`2026-01-31T20:00:00Z` is 1 February in India).
    pub fn of_instant(instant: &str) -> Option<Self> {
        instant.parse::<jiff::Timestamp>().ok().map(Self::at)
    }

    fn at(moment: jiff::Timestamp) -> Self {
        let offset =
            jiff::tz::Offset::from_seconds(INDIA_OFFSET_SECONDS).unwrap_or(jiff::tz::Offset::UTC);
        Self(offset.to_datetime(moment).date())
    }

    /// Whole days from `self` to `later`; negative when `later` is the earlier day.
    pub fn days_until(self, later: Day) -> i64 {
        self.0.duration_until(later.0).as_hours() / 24
    }

    /// The day `days` after this one (before it, for a negative number). `None` outside the
    /// years a date can hold.
    pub fn plus_days(self, days: i64) -> Option<Self> {
        let span = jiff::SignedDuration::from_secs(days.checked_mul(86_400)?);
        self.0.checked_add(span).ok().map(Self)
    }
}

impl fmt::Display for Day {
    /// `YYYY-MM-DD`.
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "{:04}-{:02}-{:02}",
            self.0.year(),
            self.0.month(),
            self.0.day()
        )
    }
}

impl Serialize for Day {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

/// `text` when it is a moment written exactly as the portal writes one, `2026-01-31T09:30:00.000Z`
/// (JavaScript's `toISOString`), and that moment exists.
///
/// For a time the portal wrote into a sentence, such as "Interview scheduled for <time>.": only
/// this one form is taken for a time, so a sentence that was reworded is not misread.
pub fn portal_instant(text: &str) -> Option<&str> {
    let bytes = text.as_bytes();
    let shaped = bytes.len() == 24
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            4 | 7 => *byte == b'-',
            10 => *byte == b'T',
            13 | 16 => *byte == b':',
            19 => *byte == b'.',
            23 => *byte == b'Z',
            _ => byte.is_ascii_digit(),
        });
    (shaped && text.parse::<jiff::Timestamp>().is_ok()).then_some(text)
}

/// A moment as a clock in India shows it: `2026-12-10T01:30:00+05:30` for
/// `2026-12-09T20:00:00.000Z`. `None` when `instant` is not an ISO timestamp with a zone.
pub fn in_india_time(instant: &str) -> Option<String> {
    let moment = instant.parse::<jiff::Timestamp>().ok()?;
    let offset = jiff::tz::Offset::from_seconds(INDIA_OFFSET_SECONDS).ok()?;
    let local = offset.to_datetime(moment);
    Some(format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}+05:30",
        local.year(),
        local.month(),
        local.day(),
        local.hour(),
        local.minute(),
        local.second()
    ))
}

/// Whether the moment `instant` has passed at the moment `now`, both written as ISO timestamps
/// with a zone. Without a readable `now` (the staff API's clock, from `whoami`) this machine's
/// clock is used. `None` when `instant` cannot be read.
pub fn has_passed(instant: &str, now: Option<&str>) -> Option<bool> {
    let instant = instant.parse::<jiff::Timestamp>().ok()?;
    let now = now
        .and_then(|now| now.parse::<jiff::Timestamp>().ok())
        .unwrap_or_else(jiff::Timestamp::now);
    Some(instant <= now)
}

/// Today in India: the staff API's own `today` (from `whoami`) when it is a readable date, and
/// otherwise this machine's clock at the fixed offset of +05:30.
pub fn today(from_whoami: Option<&str>) -> Day {
    from_whoami
        .and_then(Day::parse)
        .unwrap_or_else(Day::now_in_india)
}

// ---------------------------------------------------------------------------------------------
// For tests of keep-list structs
// ---------------------------------------------------------------------------------------------

/// Proves that `T` reads `sample` whatever type any single value in it has.
///
/// Every value inside `sample`, at every depth, is replaced in turn by a value of each other
/// JSON type, and `T` must still read the result. Call it from a unit test with the fixture the
/// tool is tested with, so a field added later without [`keep!`] is caught:
///
/// ```text
/// crate::shape::assert_tolerant::<ApplicationList>(include_str!("../../tests/fixtures/x.json"));
/// ```
#[cfg(test)]
pub(crate) fn assert_tolerant<T: serde::de::DeserializeOwned>(sample: &str) {
    #![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

    fn paths(value: &Value, here: &mut Vec<String>, found: &mut Vec<Vec<String>>) {
        match value {
            Value::Object(object) => {
                for (name, inner) in object {
                    here.push(name.clone());
                    found.push(here.clone());
                    paths(inner, here, found);
                    here.pop();
                }
            }
            Value::Array(list) => {
                for (index, inner) in list.iter().enumerate() {
                    here.push(index.to_string());
                    found.push(here.clone());
                    paths(inner, here, found);
                    here.pop();
                }
            }
            _ => {}
        }
    }
    fn slot<'a>(value: &'a mut Value, path: &[String]) -> &'a mut Value {
        path.iter().fold(value, |inner, step| match inner {
            Value::Object(object) => object.get_mut(step).unwrap(),
            Value::Array(list) => list.get_mut(step.parse::<usize>().unwrap()).unwrap(),
            _ => panic!("the path leads through a plain value"),
        })
    }

    let sample: Value = serde_json::from_str(sample).expect("the sample is JSON");
    serde_json::from_value::<T>(sample.clone()).expect("the sample itself must be readable");

    let mut found = Vec::new();
    paths(&sample, &mut Vec::new(), &mut found);
    assert!(!found.is_empty(), "the sample holds nothing to change");
    let others = [
        serde_json::json!(null),
        serde_json::json!(true),
        serde_json::json!(7),
        serde_json::json!(-1.5),
        serde_json::json!("text"),
        serde_json::json!([]),
        serde_json::json!([1, "two", null, [3], { "four": 4 }]),
        serde_json::json!({}),
        serde_json::json!({ "unexpected": { "deep": [true] } }),
    ];
    for path in &found {
        for other in &others {
            let mut changed = sample.clone();
            *slot(&mut changed, path) = other.clone();
            if let Err(error) = serde_json::from_value::<T>(changed) {
                panic!(
                    "{} cannot be {other}: {error}. Declare the struct with keep!.",
                    path.join(".")
                );
            }
        }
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

    keep! {
        struct Inner {
            label: String,
            count: u64,
        }
    }

    keep! {
        struct Outer {
            id: String,
            ai_score: f64,
            done: bool,
            delta: i64,
            skills: Vec<String>,
            inner: Inner,
            rows: Vec<Inner>,
            by_status: BTreeMap<String, u64>,
            #[serde(rename = "_odd")]
            odd: String,
        }
    }

    fn read(value: Value) -> Outer {
        serde_json::from_value(value).expect("a keep-list struct reads any object")
    }

    #[test]
    fn the_listed_fields_are_read_and_json_names_are_camel_case() {
        let outer = read(json!({
            "id": "A-1",
            "aiScore": 8.5,
            "done": true,
            "delta": -3,
            "skills": ["React", "Go"],
            "inner": { "label": "x", "count": 2, "ignored": "not kept" },
            "rows": [{ "label": "a" }, { "count": 9 }],
            "byStatus": { "Applied": 3, "Selected": 1 },
            "_odd": "renamed",
            "notListed": { "secret": true }
        }));
        assert_eq!(outer.id.as_deref(), Some("A-1"));
        assert_eq!(outer.ai_score, Some(8.5));
        assert_eq!(outer.done, Some(true));
        assert_eq!(outer.delta, Some(-3));
        assert_eq!(outer.skills.unwrap(), ["React", "Go"]);
        let inner = outer.inner.unwrap();
        assert_eq!((inner.label.as_deref(), inner.count), (Some("x"), Some(2)));
        let rows = outer.rows.unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].label.as_deref(), Some("a"));
        assert_eq!(rows[0].count, None);
        assert_eq!(rows[1].count, Some(9));
        assert_eq!(outer.by_status.unwrap()["Applied"], 3);
        assert_eq!(outer.odd.as_deref(), Some("renamed"));
    }

    #[test]
    fn a_missing_or_null_field_is_absent() {
        let outer = read(json!({ "id": null }));
        assert!(outer.id.is_none());
        assert!(outer.ai_score.is_none());
        assert!(outer.skills.is_none());
        assert!(outer.inner.is_none());
        assert!(outer.rows.is_none());
    }

    #[test]
    fn a_value_of_the_wrong_type_is_absent_and_the_rest_is_still_read() {
        let outer = read(json!({
            "id": 42,
            "aiScore": "high",
            "done": "yes",
            "delta": 2.5,
            "skills": "React",
            "inner": ["not", "an", "object"],
            "rows": { "not": "a list" },
            "byStatus": [1, 2, 3],
            "_odd": "still read"
        }));
        assert!(outer.id.is_none());
        assert!(outer.ai_score.is_none());
        assert!(outer.done.is_none());
        assert!(outer.delta.is_none());
        assert!(outer.skills.is_none());
        assert!(outer.inner.is_none());
        assert!(outer.rows.is_none());
        assert!(outer.by_status.is_none());
        assert_eq!(outer.odd.as_deref(), Some("still read"));
    }

    #[test]
    fn a_list_keeps_its_good_items_and_skips_the_others() {
        let outer = read(json!({
            "skills": ["React", 7, null, ["nested"], { "name": "Go" }, "Rust"],
            "rows": [{ "label": "a" }, "not a row", 3, null, { "label": 5, "count": 1 }],
            "byStatus": { "Applied": 3, "Odd": "many", "Selected": 1.0 }
        }));
        assert_eq!(outer.skills.unwrap(), ["React", "Rust"]);
        let rows = outer.rows.unwrap();
        assert_eq!(rows.len(), 2, "the two objects");
        assert_eq!(rows[0].label.as_deref(), Some("a"));
        assert_eq!(
            (rows[1].label.as_deref(), rows[1].count),
            (None, Some(1)),
            "a wrong field inside a row only loses that field"
        );
        let counts = outer.by_status.unwrap();
        assert_eq!(counts.len(), 2);
        assert_eq!(counts["Selected"], 1);
    }

    #[test]
    fn numbers_are_read_by_what_they_mean() {
        let read_as = |value: Value| {
            let outer = read(json!({ "aiScore": value.clone(), "delta": value.clone() }));
            let inner: Inner = serde_json::from_value(json!({ "count": value })).unwrap();
            (outer.ai_score, outer.delta, inner.count)
        };
        assert_eq!(read_as(json!(3)), (Some(3.0), Some(3), Some(3)));
        assert_eq!(read_as(json!(3.0)), (Some(3.0), Some(3), Some(3)));
        assert_eq!(read_as(json!(-3)), (Some(-3.0), Some(-3), None));
        assert_eq!(read_as(json!(3.5)), (Some(3.5), None, None));
        assert_eq!(
            read_as(json!(u64::MAX)).2,
            Some(u64::MAX),
            "a large count is kept"
        );
        assert_eq!(read_as(json!(u64::MAX)).1, None, "but does not fit i64");
        assert_eq!(read_as(json!(1e300)).1, None);
    }

    #[test]
    fn the_top_of_a_reply_is_strict_unless_it_is_wrapped() {
        // A reply that is not an object at all is a broken contract, not an empty answer. (Left
        // to itself, serde would read a list into a struct field by field.)
        for not_an_object in [
            json!([1, 2]),
            json!(["A-1", 8.5, true]),
            json!(null),
            json!("x"),
            json!(7),
        ] {
            assert!(
                serde_json::from_value::<Outer>(not_an_object.clone()).is_err(),
                "{not_an_object}"
            );
            assert!(
                serde_json::from_str::<Outer>(&not_an_object.to_string()).is_err(),
                "{not_an_object}"
            );
        }
        assert!(serde_json::from_str::<Outer>("{}").is_ok());
        // A method that answers with a bare list is read through `Lenient`.
        let list: Lenient<Vec<Inner>> =
            serde_json::from_value(json!([{ "label": "a" }, 4])).unwrap();
        assert_eq!(list.0.unwrap().len(), 1);
        let not_a_list: Lenient<Vec<Inner>> = serde_json::from_value(json!("oops")).unwrap();
        assert!(not_a_list.0.is_none());
    }

    keep! {
        struct WithNull {
            offer: Nullable<Inner>,
            count: Nullable<u64>,
            label: String,
        }
    }

    #[test]
    fn a_nullable_field_tells_none_from_missing_and_from_unreadable() {
        let read = |value: Value| serde_json::from_value::<WithNull>(value).unwrap();

        // There: the value.
        let there = read(json!({ "offer": { "label": "x" }, "count": 3 }));
        assert!(matches!(
            there.offer,
            Some(Nullable::Value(ref inner)) if inner.label.as_deref() == Some("x")
        ));
        assert!(matches!(there.count, Some(Nullable::Value(3))));
        assert_eq!(there.count.and_then(Nullable::value), Some(3));

        // `null`: the staff API says there is none.
        let none = read(json!({ "offer": null, "count": null, "label": null }));
        assert!(matches!(none.offer, Some(Nullable::Null)));
        assert!(matches!(none.count, Some(Nullable::Null)));
        assert!(none.count.and_then(Nullable::value).is_none());
        // Every other kind of field still reads `null` as absent.
        assert!(none.label.is_none());

        // Missing, or of another type: not told, which is not the same as "none".
        let missing = read(json!({}));
        assert!(missing.offer.is_none() && missing.count.is_none());
        let wrong = read(json!({ "offer": "none", "count": [null] }));
        assert!(wrong.offer.is_none() && wrong.count.is_none());

        // The same from text, where `null` arrives as a unit and not as a value.
        let from_text: WithNull = serde_json::from_str(r#"{"offer":null,"count":7}"#).unwrap();
        assert!(matches!(from_text.offer, Some(Nullable::Null)));
        assert!(matches!(from_text.count, Some(Nullable::Value(7))));

        assert_tolerant::<WithNull>(r#"{ "offer": { "label": "x", "count": 1 }, "count": 3 }"#);
        assert_tolerant::<WithNull>(r#"{ "offer": null, "count": null }"#);
    }

    #[test]
    fn one_reply_can_be_read_into_two_keep_lists() {
        let text = r#"{ "id": "A-1", "aiScore": 8.5, "label": "x", "count": 2, "other": [1] }"#;
        let Both(outer, inner) = serde_json::from_str::<Both<Outer, Inner>>(text).unwrap();
        assert_eq!(outer.id.as_deref(), Some("A-1"));
        assert_eq!(outer.ai_score, Some(8.5));
        assert_eq!(
            (inner.label.as_deref(), inner.count),
            (Some("x"), Some(2)),
            "each struct reads its own fields of the same object"
        );

        // The same from a value, which is how a test reads a fixture.
        let Both(outer, inner): Both<Outer, Inner> =
            serde_json::from_value(json!({ "id": "A-2", "label": 5 })).unwrap();
        assert_eq!(outer.id.as_deref(), Some("A-2"));
        assert!(inner.label.is_none());

        // As the whole of a reply it has to be an object, like each of the two.
        for not_an_object in [json!([1, 2]), json!(null), json!("x"), json!(7)] {
            assert!(
                serde_json::from_value::<Both<Outer, Inner>>(not_an_object.clone()).is_err(),
                "{not_an_object}"
            );
        }
        let broken = serde_json::from_str::<Both<Outer, Inner>>(r#"{"id": "A-1", "label": "#);
        assert!(broken.is_err());
        // What went wrong is not quoted back.
        let odd = serde_json::from_str::<Both<Outer, Inner>>(r#"["secret-value"]"#);
        assert!(!odd.err().unwrap().to_string().contains("secret-value"));

        assert_tolerant::<Both<Outer, Inner>>(text);
    }

    #[test]
    fn only_the_portals_own_form_is_taken_for_a_moment() {
        assert_eq!(
            portal_instant("2026-12-28T09:30:00.000Z"),
            Some("2026-12-28T09:30:00.000Z")
        );
        for not_one in [
            "2026-12-28T09:30:00Z",
            "2026-12-28T09:30:00.000+05:30",
            "2026-12-28 09:30:00.000Z",
            "2026-12-28T09:30:00.000z",
            "2026-13-28T09:30:00.000Z",
            "2026-02-30T09:30:00.000Z",
            "2026-12-28T25:30:00.000Z",
            "2026-12-28T09:30:00.000Z.",
            " 2026-12-28T09:30:00.000Z",
            "2026-12-28T09:30:00.00０Z",
            "2026-12-28",
            "tomorrow at ten",
            "",
        ] {
            assert_eq!(portal_instant(not_one), None, "{not_one:?}");
        }
    }

    #[test]
    fn a_moment_is_shown_as_the_clock_in_india_shows_it() {
        assert_eq!(
            in_india_time("2026-12-09T20:00:00.000Z").as_deref(),
            Some("2026-12-10T01:30:00+05:30")
        );
        assert_eq!(
            in_india_time("2026-12-08T09:30:00Z").as_deref(),
            Some("2026-12-08T15:00:00+05:30")
        );
        // Whatever zone it was written in.
        assert_eq!(
            in_india_time("2026-12-31T23:59:59-08:00").as_deref(),
            Some("2027-01-01T13:29:59+05:30")
        );
        for not_a_moment in ["2026-12-09", "tomorrow", "", "2026-12-09T20:00:00"] {
            assert_eq!(in_india_time(not_a_moment), None, "{not_a_moment:?}");
        }
    }

    #[test]
    fn a_deadline_has_passed_or_not_by_the_staff_apis_clock() {
        let now = Some("2026-12-25T06:30:00.000Z");
        assert_eq!(has_passed("2026-12-25T06:29:59.000Z", now), Some(true));
        assert_eq!(has_passed("2026-12-25T06:30:00.000Z", now), Some(true));
        assert_eq!(has_passed("2026-12-25T06:30:00.001Z", now), Some(false));
        // Moments are compared, whatever zone each is written in.
        assert_eq!(has_passed("2026-12-25T11:59:00+05:30", now), Some(true));
        assert_eq!(has_passed("2026-12-25T12:01:00+05:30", now), Some(false));
        assert_eq!(has_passed("next week", now), None);
        assert_eq!(has_passed("2026-12-25", now), None);
        // Without a readable clock from the staff API, this machine's own is used.
        assert_eq!(has_passed("2000-01-01T00:00:00Z", None), Some(true));
        assert_eq!(
            has_passed("2999-01-01T00:00:00Z", Some("soon")),
            Some(false)
        );
    }

    shown! {
        struct Shown {
            name: String,
            count: u64,
            flag: bool,
            list: Vec<String>,
            inner: ShownInner,
        }
    }
    shown! {
        struct ShownInner {
            label: String,
        }
    }

    #[test]
    fn a_part_of_an_answer_is_written_without_what_was_not_told() {
        assert_eq!(serde_json::to_value(Shown::default()).unwrap(), json!({}));
        let part = Shown {
            name: Some("Asha".to_owned()),
            count: Some(0),
            flag: Some(false),
            list: Some(Vec::new()),
            inner: Some(ShownInner::default()),
        };
        // What was told is written, also when it is zero, false or empty.
        assert_eq!(
            serde_json::to_value(part).unwrap(),
            json!({ "name": "Asha", "count": 0, "flag": false, "list": [], "inner": {} })
        );
        let text = serde_json::to_string(&Shown {
            name: Some("Asha".to_owned()),
            ..Shown::default()
        })
        .unwrap();
        assert_eq!(text, r#"{"name":"Asha"}"#, "nothing is written as null");
    }

    #[test]
    fn broken_json_is_still_an_error() {
        assert!(serde_json::from_str::<Outer>(r#"{"id": "A-1", "skills": ["#).is_err());
        assert!(serde_json::from_str::<Outer>(r#"{"inner": {"label": }}"#).is_err());
    }

    #[test]
    fn the_tolerance_check_passes_for_a_keep_list_and_catches_a_strict_struct() {
        let sample = r#"{
            "id": "A-1", "aiScore": 8.5, "done": true, "delta": -3, "skills": ["React"],
            "inner": { "label": "x", "count": 2 }, "rows": [{ "label": "a", "count": 1 }],
            "byStatus": { "Applied": 3 }, "_odd": "x"
        }"#;
        assert_tolerant::<Outer>(sample);

        #[derive(Deserialize)]
        struct Strict {
            #[expect(dead_code, reason = "only read by the deserialiser")]
            id: Option<String>,
        }
        let caught = std::panic::catch_unwind(|| assert_tolerant::<Strict>(r#"{"id": "A-1"}"#));
        assert!(caught.is_err(), "a plain Option field fails on a number");
    }

    #[test]
    fn cut_keeps_short_text_and_marks_what_it_shortens() {
        assert_eq!(cut("hello", 10), "hello");
        assert!(matches!(cut("hello", 5), Cow::Borrowed(_)));
        assert_eq!(cut("hello world", 5), format!("hello{CUT_MARKER}"));
        // No space is left hanging before the marker.
        assert_eq!(cut("hello world", 6), format!("hello{CUT_MARKER}"));
        assert_eq!(cut("", 0), "");
        assert_eq!(cut("abc", 0), CUT_MARKER);
    }

    #[test]
    fn cut_never_splits_a_character() {
        // Two bytes, three bytes and four bytes per character, and a joined emoji.
        let text = "naïve — नमस्ते 👩‍💻 done";
        for max in 0..=text.chars().count() + 1 {
            let shortened = cut(text, max);
            let kept = shortened.strip_suffix(CUT_MARKER).unwrap_or(&shortened);
            assert!(text.starts_with(kept), "{max}: {kept:?}");
            assert!(kept.chars().count() <= max, "{max}: {kept:?}");
        }
        assert_eq!(cut("नमस्ते", 2), format!("नम{CUT_MARKER}"));
        assert_eq!(cut("日本語のテキスト", 3), format!("日本語{CUT_MARKER}"));
    }

    #[test]
    fn a_page_knows_whether_more_follows() {
        assert_eq!(
            serde_json::to_value(Page::new(1, 20, 45)).unwrap(),
            json!({ "page": 1, "page_size": 20, "total": 45, "has_more": true })
        );
        assert!(Page::new(2, 20, 45).has_more);
        assert!(!Page::new(3, 20, 45).has_more);
        assert!(!Page::new(1, 20, 20).has_more);
        assert!(!Page::new(1, 20, 0).has_more);
        assert!(!Page::new(u64::MAX, u64::MAX, 5).has_more);
    }

    #[test]
    fn rows_are_counted_until_the_budget_is_full() {
        let row = json!({ "name": "0123456789" }); // {"name":"0123456789"} is 21 bytes
        assert_eq!(compact_len(&row), 21);
        let rows = vec![row; 10];
        // 21 for the first row, 22 for each further one (the comma).
        assert_eq!(rows_that_fit(&rows, 0, 21), 1);
        assert_eq!(rows_that_fit(&rows, 0, 42), 1);
        assert_eq!(rows_that_fit(&rows, 0, 43), 2);
        assert_eq!(rows_that_fit(&rows, 100, 143), 2);
        assert_eq!(rows_that_fit(&rows, 0, 20), 0);
        assert_eq!(rows_that_fit(&rows, 0, 10_000), 10);
        assert_eq!(rows_that_fit(&[], 0, 0), 0);
        // Sizes that do not fit a number are "too big", not a wrap-around to "small".
        assert_eq!(rows_that_fit(&rows, usize::MAX, usize::MAX - 1), 0);
    }

    #[test]
    fn a_day_is_read_strictly() {
        assert_eq!(Day::parse("2026-12-25").unwrap().to_string(), "2026-12-25");
        assert_eq!(Day::parse("2028-02-29").unwrap().to_string(), "2028-02-29");
        for bad in [
            "2026-02-30",
            "2026-13-01",
            "2026-00-10",
            "2026-1-5",
            "26-01-05",
            "2026-01-05T00:00:00Z",
            "2026/01/05",
            " 2026-01-05",
            "2026-01-05 ",
            "2026-01-0５",
            "+026-01-05",
            "2026-01",
            "",
            "today",
        ] {
            assert!(Day::parse(bad).is_none(), "{bad:?}");
        }
        assert_eq!(
            serde_json::to_value(Day::parse("2026-01-05").unwrap()).unwrap(),
            json!("2026-01-05")
        );
    }

    #[test]
    fn days_are_counted_in_india_time() {
        let day = |text: &str| Day::parse(text).unwrap();
        assert_eq!(day("2026-12-25").days_until(day("2026-12-25")), 0);
        assert_eq!(day("2026-12-25").days_until(day("2027-01-01")), 7);
        assert_eq!(day("2027-01-01").days_until(day("2026-12-25")), -7);
        assert_eq!(day("2028-02-28").days_until(day("2028-03-01")), 2);
        assert_eq!(day("2026-12-25").plus_days(7), Some(day("2027-01-01")));
        assert_eq!(day("2026-03-01").plus_days(-1), Some(day("2026-02-28")));
        assert_eq!(day("2026-03-01").plus_days(i64::MAX), None);
        assert_eq!(day("2026-03-01").plus_days(100_000_000), None);

        // Half past six in the evening UTC is already the next day in India.
        assert_eq!(
            Day::of_instant("2026-01-31T18:29:59Z"),
            Some(day("2026-01-31"))
        );
        assert_eq!(
            Day::of_instant("2026-01-31T18:30:00Z"),
            Some(day("2026-02-01"))
        );
        assert_eq!(
            Day::of_instant("2026-02-01T00:10:00+05:30"),
            Some(day("2026-02-01"))
        );
        assert_eq!(
            Day::of_instant("2026-01-31T20:00:00.000Z"),
            Some(day("2026-02-01"))
        );
        assert_eq!(Day::of_instant("2026-01-31"), None);
        assert_eq!(Day::of_instant("not a time"), None);
    }

    #[test]
    fn today_prefers_the_staff_api_and_falls_back_to_the_clock() {
        assert_eq!(today(Some("2026-12-25")).to_string(), "2026-12-25");
        // Unreadable or missing: this machine's clock at +05:30, which is within a day of UTC.
        let utc_today = Day(jiff::tz::Offset::UTC
            .to_datetime(jiff::Timestamp::now())
            .date());
        for missing in [None, Some("tomorrow"), Some("")] {
            let fallback = today(missing);
            assert!(
                (0..=1).contains(&utc_today.days_until(fallback)),
                "{fallback}"
            );
        }
    }
}
