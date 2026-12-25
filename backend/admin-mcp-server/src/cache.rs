//! A small cache of shaped data, shared by the tool calls of one staff key.
//!
//! It exists for a few replies that almost every tool call needs and that change rarely: who the
//! key acts as, and the list of batches. Without it each tool call would begin with two extra
//! round trips to the staff API.
//!
//! Rules, in the order they matter:
//!
//! - **A cached value never answers for a key on its own.** A tool call must have made at least
//!   one successful, authenticated staff API request before anything cached goes into its answer,
//!   so that a revoked key fails at once and not when its entries expire. Tools cannot get this
//!   wrong: they reach the cache only through [`crate::ctx::Ctx`], which records the use, and the
//!   guard in `server.rs` makes the check before any answer leaves.
//! - **It is keyed by the full SHA-256 of the key** plus a [`Slot`], never by the staff member,
//!   so a Test-mode key and a regular key of the same person share nothing.
//! - **Only what a [`Slot`] names is cached**: `whoami`, `program.batches`, and later
//!   `program.list` and the shaped overview. Lists of people are never cached. Adding a slot is a
//!   decision about personal data kept in memory; make it here, where it can be reviewed.
//! - **Only successes are stored**, each for [`TTL`]. There are at most [`MAX_ENTRIES`] entries;
//!   an expired entry is dropped when it is asked for and when room is needed.

use std::{
    any::Any,
    collections::HashMap,
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use tokio::time::Instant;

/// How long an entry is served.
pub const TTL: Duration = Duration::from_secs(30);
/// How many entries the cache holds at most, over all keys.
pub const MAX_ENTRIES: usize = 256;

/// What may be cached. See the module comment before adding one.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Slot {
    /// The shaped reply of `GET /staff/v1/whoami`.
    WhoAmI,
    /// The shaped reply of `program.batches`.
    Batches,
    /// The shaped reply of `program.list` (the internship roles).
    Roles,
    /// The shaped dashboard overview for one scope; the text names the batch and schedule.
    Overview(String),
}

/// See the module comment.
#[derive(Default)]
pub struct Cache {
    entries: Mutex<HashMap<(KeyDigest, Slot), Entry>>,
}

type KeyDigest = [u8; 32];

struct Entry {
    value: Arc<dyn Any + Send + Sync>,
    expires: Instant,
}

impl Cache {
    pub fn new() -> Self {
        Self::default()
    }

    /// The value stored for this key and slot, if there is one, it has not expired and it has
    /// the type asked for.
    pub fn get<T: Send + Sync + 'static>(&self, key: &KeyDigest, slot: &Slot) -> Option<Arc<T>> {
        self.get_at(key, slot, Instant::now())
    }

    /// Stores a value for [`TTL`], replacing what was there.
    pub fn put<T: Send + Sync + 'static>(&self, key: &KeyDigest, slot: Slot, value: Arc<T>) {
        self.put_at(key, slot, value, Instant::now());
    }

    /// Drops everything stored for one key: used when the staff API says the key is no longer
    /// valid, or that the person's access has changed.
    pub fn forget(&self, key: &KeyDigest) {
        self.lock().retain(|(owner, _), _| owner != key);
    }

    /// How many entries are stored, expired ones included.
    pub fn len(&self) -> usize {
        self.lock().len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    fn get_at<T: Send + Sync + 'static>(
        &self,
        key: &KeyDigest,
        slot: &Slot,
        now: Instant,
    ) -> Option<Arc<T>> {
        let mut entries = self.lock();
        let place = (*key, slot.clone());
        let entry = entries.get(&place)?;
        if entry.expires <= now {
            entries.remove(&place);
            return None;
        }
        Arc::clone(&entry.value).downcast::<T>().ok()
    }

    fn put_at<T: Send + Sync + 'static>(
        &self,
        key: &KeyDigest,
        slot: Slot,
        value: Arc<T>,
        now: Instant,
    ) {
        let mut entries = self.lock();
        let place = (*key, slot);
        if !entries.contains_key(&place) && entries.len() >= MAX_ENTRIES {
            entries.retain(|_, entry| entry.expires > now);
            // Still full of live entries: the one that would expire first makes room.
            if entries.len() >= MAX_ENTRIES
                && let Some(oldest) = entries
                    .iter()
                    .min_by_key(|(_, entry)| entry.expires)
                    .map(|(place, _)| place.clone())
            {
                entries.remove(&oldest);
            }
        }
        entries.insert(
            place,
            Entry {
                value,
                expires: now + TTL,
            },
        );
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<(KeyDigest, Slot), Entry>> {
        // A panic while the lock was held cannot leave the map half-updated in a harmful way,
        // so a poisoned lock is used as it is.
        self.entries.lock().unwrap_or_else(PoisonError::into_inner)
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

    use super::*;

    fn key(number: usize) -> KeyDigest {
        let mut bytes = [0_u8; 32];
        bytes[..8].copy_from_slice(&number.to_be_bytes());
        bytes
    }

    #[test]
    fn a_value_is_served_until_it_expires_and_then_it_is_gone() {
        let cache = Cache::new();
        let start = Instant::now();
        cache.put_at(
            &key(1),
            Slot::Batches,
            Arc::new("batches".to_owned()),
            start,
        );

        let found = cache.get_at::<String>(&key(1), &Slot::Batches, start);
        assert_eq!(found.as_deref().map(String::as_str), Some("batches"));
        let almost = start + TTL - Duration::from_millis(1);
        assert!(
            cache
                .get_at::<String>(&key(1), &Slot::Batches, almost)
                .is_some()
        );
        assert_eq!(cache.len(), 1);

        assert!(
            cache
                .get_at::<String>(&key(1), &Slot::Batches, start + TTL)
                .is_none()
        );
        assert_eq!(cache.len(), 0, "asking for an expired entry removes it");
    }

    #[test]
    fn entries_are_kept_apart_by_key_and_by_slot() {
        let cache = Cache::new();
        let now = Instant::now();
        cache.put_at(&key(1), Slot::WhoAmI, Arc::new(1_u32), now);
        cache.put_at(&key(1), Slot::Batches, Arc::new(2_u32), now);
        cache.put_at(&key(2), Slot::WhoAmI, Arc::new(3_u32), now);
        cache.put_at(
            &key(1),
            Slot::Overview("Batch 1".to_owned()),
            Arc::new(4_u32),
            now,
        );
        cache.put_at(
            &key(1),
            Slot::Overview("Batch 2".to_owned()),
            Arc::new(5_u32),
            now,
        );

        let get =
            |owner: usize, slot: Slot| cache.get_at::<u32>(&key(owner), &slot, now).map(|v| *v);
        assert_eq!(get(1, Slot::WhoAmI), Some(1));
        assert_eq!(get(1, Slot::Batches), Some(2));
        assert_eq!(get(2, Slot::WhoAmI), Some(3));
        assert_eq!(get(2, Slot::Batches), None);
        assert_eq!(get(3, Slot::WhoAmI), None);
        assert_eq!(get(1, Slot::Overview("Batch 1".to_owned())), Some(4));
        assert_eq!(get(1, Slot::Overview("Batch 2".to_owned())), Some(5));
        assert_eq!(get(1, Slot::Overview("Batch 3".to_owned())), None);
        assert_eq!(get(1, Slot::Roles), None);
    }

    #[test]
    fn a_value_of_another_type_is_not_handed_out() {
        let cache = Cache::new();
        let now = Instant::now();
        cache.put_at(&key(1), Slot::WhoAmI, Arc::new(7_u32), now);
        assert!(
            cache
                .get_at::<String>(&key(1), &Slot::WhoAmI, now)
                .is_none()
        );
        assert_eq!(
            cache.get_at::<u32>(&key(1), &Slot::WhoAmI, now).as_deref(),
            Some(&7)
        );
    }

    #[test]
    fn storing_again_replaces_the_value_and_starts_its_time_again() {
        let cache = Cache::new();
        let start = Instant::now();
        cache.put_at(&key(1), Slot::WhoAmI, Arc::new(1_u32), start);
        let later = start + Duration::from_secs(20);
        cache.put_at(&key(1), Slot::WhoAmI, Arc::new(2_u32), later);
        assert_eq!(cache.len(), 1);
        let after_the_first_would_have_expired = start + TTL + Duration::from_secs(5);
        assert_eq!(
            cache
                .get_at::<u32>(&key(1), &Slot::WhoAmI, after_the_first_would_have_expired)
                .as_deref(),
            Some(&2)
        );
    }

    #[test]
    fn forgetting_a_key_drops_all_its_entries_and_nobody_elses() {
        let cache = Cache::new();
        cache.put(&key(1), Slot::WhoAmI, Arc::new(1_u32));
        cache.put(&key(1), Slot::Batches, Arc::new(2_u32));
        cache.put(&key(2), Slot::WhoAmI, Arc::new(3_u32));
        cache.forget(&key(1));
        assert!(cache.get::<u32>(&key(1), &Slot::WhoAmI).is_none());
        assert!(cache.get::<u32>(&key(1), &Slot::Batches).is_none());
        assert_eq!(
            cache.get::<u32>(&key(2), &Slot::WhoAmI).as_deref(),
            Some(&3)
        );
        assert_eq!(cache.len(), 1);
        assert!(!cache.is_empty());
    }

    #[test]
    fn the_cache_never_holds_more_than_its_limit() {
        let cache = Cache::new();
        let start = Instant::now();
        // Each entry a millisecond younger than the one before.
        for number in 0..MAX_ENTRIES {
            let at = start + Duration::from_millis(number as u64);
            cache.put_at(&key(number), Slot::WhoAmI, Arc::new(number), at);
        }
        assert_eq!(cache.len(), MAX_ENTRIES);

        // Full of live entries: the one closest to expiry makes room.
        let now = start + Duration::from_secs(1);
        cache.put_at(&key(MAX_ENTRIES), Slot::WhoAmI, Arc::new(MAX_ENTRIES), now);
        assert_eq!(cache.len(), MAX_ENTRIES);
        assert!(cache.get_at::<usize>(&key(0), &Slot::WhoAmI, now).is_none());
        assert!(cache.get_at::<usize>(&key(1), &Slot::WhoAmI, now).is_some());
        assert!(
            cache
                .get_at::<usize>(&key(MAX_ENTRIES), &Slot::WhoAmI, now)
                .is_some()
        );

        // Replacing an entry that is already there needs no room.
        cache.put_at(&key(1), Slot::WhoAmI, Arc::new(0_usize), now);
        assert_eq!(cache.len(), MAX_ENTRIES);
        assert!(cache.get_at::<usize>(&key(2), &Slot::WhoAmI, now).is_some());

        // Once the old entries have expired, one new entry clears them all out.
        let much_later = start + TTL + Duration::from_secs(2);
        cache.put_at(&key(9_999), Slot::Batches, Arc::new(1_usize), much_later);
        assert_eq!(cache.len(), 1);
    }

    #[test]
    fn a_poisoned_lock_does_not_take_the_cache_down() {
        let cache = Arc::new(Cache::new());
        let poisoner = Arc::clone(&cache);
        let _ = std::thread::spawn(move || {
            let _guard = poisoner.entries.lock().unwrap();
            panic!("poison the cache lock");
        })
        .join();
        assert!(cache.entries.is_poisoned());
        cache.put(&key(1), Slot::WhoAmI, Arc::new(1_u32));
        assert_eq!(
            cache.get::<u32>(&key(1), &Slot::WhoAmI).as_deref(),
            Some(&1)
        );
    }
}
