//! Small helpers shared by `standing.rs`, `needing_work.rs` and `setup.rs`.

/// One page of `rows`, and how many rows there are in all. For a list this server has whole
/// and pages itself, because the staff API sends it without pages.
pub(crate) fn paged<T>(rows: Vec<T>, page: u64, page_size: u64) -> (Vec<T>, u64) {
    let total = u64::try_from(rows.len()).unwrap_or(u64::MAX);
    let skip =
        usize::try_from(page.saturating_sub(1).saturating_mul(page_size)).unwrap_or(usize::MAX);
    let take = usize::try_from(page_size).unwrap_or(usize::MAX);
    (rows.into_iter().skip(skip).take(take).collect(), total)
}

/// How many of `all` are left out when `shown` are shown; `None` when none are.
pub(crate) fn more_than(all: usize, shown: usize) -> Option<usize> {
    Some(all.saturating_sub(shown)).filter(|more| *more > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paging_here_cuts_a_list_into_the_pages_asked_for() {
        let rows: Vec<u32> = (0..7).collect();
        assert_eq!(paged(rows.clone(), 1, 3), (vec![0, 1, 2], 7));
        assert_eq!(paged(rows.clone(), 3, 3), (vec![6], 7));
        assert_eq!(paged(rows.clone(), 4, 3), (vec![], 7));
        assert_eq!(paged(rows, 100_000, 50), (vec![], 7));
        assert_eq!(paged(Vec::<u32>::new(), 1, 25), (vec![], 0));
    }

    #[test]
    fn what_is_left_out_is_counted_and_nothing_left_out_is_not_said() {
        assert_eq!(more_than(25, 20), Some(5));
        assert_eq!(more_than(20, 20), None);
        assert_eq!(more_than(3, 20), None);
        assert_eq!(more_than(0, 0), None);
    }
}
