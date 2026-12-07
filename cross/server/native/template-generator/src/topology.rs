use crate::model::*;

pub fn scan_line(mask: &Mask, line: usize, down: bool) -> Vec<Run> {
    let size = if down { mask.rows } else { mask.cols };
    let base = if down { line } else { line * mask.cols };
    let stride = if down { mask.cols } else { 1 };
    let mut runs = Vec::new();
    let mut offset = 0;
    while offset < size {
        let first = offset;
        while offset < size && !mask.barrier(base + offset * stride) {
            offset += 1;
        }
        let length = offset - first;
        if length >= 2 {
            let start = base + first * stride;
            runs.push(Run {
                start,
                down,
                length,
            });
        }
        offset += 1;
    }
    runs
}
pub fn scan(mask: &Mask) -> Vec<Run> {
    let mut runs: Vec<_> = (0..mask.rows)
        .flat_map(|r| scan_line(mask, r, false))
        .collect();
    let mut v: Vec<_> = (0..mask.cols)
        .flat_map(|c| scan_line(mask, c, true))
        .collect();
    // Vertical run starts are distinct, so an unstable sort has identical order.
    v.sort_unstable_by_key(|s| s.start);
    runs.extend(v);
    runs
}
// The public request validates both dimensions at 40 cells or fewer.
#[derive(Clone)]
pub struct RunIndex {
    rows: [u64; 42],
    columns: [u64; 42],
}

impl RunIndex {
    pub fn new(mask: &Mask) -> Self {
        let mut index = Self {
            rows: [0; 42],
            columns: [0; 42],
        };
        for (cell, &kind) in mask.cells.iter().enumerate() {
            if kind == LETTER {
                let (row, col) = (cell / mask.cols, cell % mask.cols);
                index.rows[row + 1] |= 1 << col;
                index.columns[col + 1] |= 1 << row;
            }
        }
        index
    }

    /// Derive a candidate fingerprint from the committed row bits. Regional
    /// proposals can mention the same cell twice or include unmodified cells.
    pub fn changed_hash(&self, mut hash: u64, mask: &Mask, changed: &[usize]) -> u64 {
        for (at, &cell) in changed.iter().enumerate() {
            let was_letter = self.rows[1 + cell / mask.cols] & (1 << (cell % mask.cols)) != 0;
            if was_letter != (mask.cells[cell] == LETTER) && !changed[..at].contains(&cell) {
                let key = (cell as u64 + 1).wrapping_mul(0x9e3779b97f4a7c15);
                hash ^= (key ^ (key >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
            }
        }
        hash
    }
    pub fn commit(&mut self, mask: &Mask, changed: &[usize]) {
        for &cell in changed {
            let (row, col) = (cell / mask.cols, cell % mask.cols);
            let (horizontal, vertical) = (1 << col, 1 << row);
            if mask.cells[cell] == LETTER {
                self.rows[row + 1] |= horizontal;
                self.columns[col + 1] |= vertical;
            } else {
                self.rows[row + 1] &= !horizontal;
                self.columns[col + 1] &= !vertical;
            }
        }
    }

    fn collect(&self, mask: &Mask) -> Vec<Run> {
        let mut runs = Vec::with_capacity(mask.cells.len() / 4);
        for (row, &bits) in self.rows[1..=mask.rows].iter().enumerate() {
            let mut starts = bits & !(bits << 1) & (bits >> 1);
            while starts != 0 {
                let col = starts.trailing_zeros() as usize;
                starts &= starts - 1;
                runs.push(Run {
                    start: row * mask.cols + col,
                    down: false,
                    length: (bits >> col).trailing_ones() as usize,
                });
            }
        }
        for row in 0..mask.rows.saturating_sub(1) {
            let previous = self.rows[row];
            let mut starts = self.rows[row + 1] & !previous & self.rows[row + 2];
            while starts != 0 {
                let col = starts.trailing_zeros() as usize;
                starts &= starts - 1;
                runs.push(Run {
                    start: row * mask.cols + col,
                    down: true,
                    length: (self.columns[col + 1] >> row).trailing_ones() as usize,
                });
            }
        }
        runs
    }

    #[cfg(test)]
    pub fn runs(&self, mask: &Mask, changed: &[usize]) -> Vec<Run> {
        let mut trial = self.clone();
        trial.commit(mask, changed);
        trial.collect(mask)
    }

    fn checked(&self, mask: &Mask, changed: &[usize]) -> Option<Self> {
        let mut trial = self.clone();
        trial.commit(mask, changed);
        let mut short = 0;
        for &bits in trial.rows[1..=mask.rows]
            .iter()
            .chain(&trial.columns[1..=mask.cols])
        {
            let starts = bits & !(bits << 1);
            short += (starts & (bits >> 1) & !(bits >> 2)).count_ones();
            if short > 1 {
                return None;
            }
            let mut span = 1;
            let mut contiguous = bits;
            while span * 2 <= MAX_ANSWER_LENGTH {
                contiguous &= contiguous >> span;
                span *= 2;
            }
            if contiguous & (contiguous >> (MAX_ANSWER_LENGTH + 1 - span)) != 0 {
                return None;
            }
        }
        Some(trial)
    }

    #[cfg(test)]
    pub fn checked_runs(&self, mask: &Mask, changed: &[usize]) -> Option<Vec<Run>> {
        Some(self.checked(mask, changed)?.collect(mask))
    }

    pub fn evaluate(
        &self,
        mask: &Mask,
        changed: &[usize],
        arrows: &ArrowTable,
    ) -> Option<Evaluation> {
        let trial = self.checked(mask, changed)?;
        let runs = trial.collect(mask);
        materialize(mask, runs, arrows, &trial.rows, &trial.columns)
    }
}

pub fn membership_ids(mask: &Mask, runs: &[Run]) -> (Vec<usize>, Vec<usize>) {
    let mut h = vec![NONE; mask.cells.len()];
    let mut v = h.clone();
    for (id, run) in runs.iter().enumerate() {
        for i in run.cells(mask.cols) {
            if run.down {
                v[i] = id;
            } else {
                h[i] = id;
            }
        }
    }
    (h, v)
}
pub fn memberships(mask: &Mask, runs: &[Run]) -> (Vec<usize>, Vec<usize>, Vec<usize>) {
    let (h, v) = membership_ids(mask, runs);
    let mut counts = vec![0; runs.len()];
    for i in 0..h.len() {
        if h[i] != NONE && v[i] != NONE {
            counts[h[i]] += 1;
            counts[v[i]] += 1;
        }
    }
    (h, v, counts)
}
#[cfg(test)]
pub fn matching_arrows<'a>(arrows: &'a ArrowTable, dirs: &[u8]) -> impl Iterator<Item = &'a Arrow> {
    arrows.matching(dirs)
}
#[cfg(test)]
pub fn fits(mask: &Mask, start: usize, arrow: &Arrow) -> bool {
    arrow.offsets.iter().all(|p| {
        mask.offset(start, p[0], p[1])
            .is_some_and(|i| mask.cells[i] == CLUE)
    })
}
fn connected_letters(rows: &[u64; 42], height: usize) -> bool {
    let Some(start) = (1..=height).find(|&r| rows[r] != 0) else {
        return false;
    };
    let mut remaining = *rows;
    let mut pending = vec![(start, 1 << rows[start].trailing_zeros())];
    while let Some((row, seed)) = pending.pop() {
        let mut reached = seed & remaining[row];
        if reached == 0 {
            continue;
        }
        loop {
            let expanded = reached | (((reached << 1) | (reached >> 1)) & remaining[row]);
            if expanded == reached {
                break;
            }
            reached = expanded;
        }
        remaining[row] &= !reached;
        for neighbor in [row - 1, row + 1] {
            let next = reached & remaining[neighbor];
            if next != 0 {
                pending.push((neighbor, next));
            }
        }
    }
    remaining[1..=height].iter().all(|&r| r == 0)
}
// RunIndex emits horizontal words first, then vertical words, both in start-cell order.
fn materialize(
    mask: &Mask,
    runs: Vec<Run>,
    arrows: &ArrowTable,
    rows: &[u64; 42],
    columns: &[u64; 42],
) -> Option<Evaluation> {
    if runs.is_empty() {
        return None;
    }
    let mut intersections = 0;
    for run in &runs {
        let (row, col) = (run.start / mask.cols, run.start % mask.cols);
        let (neighbors, pos) = if run.down {
            (columns[col] | columns[col + 2], row)
        } else {
            (rows[row] | rows[row + 2], col)
        };
        let across = ((neighbors >> pos) & ((1 << run.length) - 1)).count_ones();
        if across < 2 {
            return None;
        }
        if !run.down {
            intersections += across as usize;
        }
    }
    // Maximal word runs connect precisely the orthogonally adjacent letters.
    // Isolated letters likewise keep the cell graph disconnected.
    if !connected_letters(rows, mask.rows) {
        return None;
    }
    let (horizontal, vertical) = runs.split_at(runs.partition_point(|r| !r.down));
    let mut horizontal = horizontal.iter().peekable();
    let mut vertical = vertical.iter().peekable();
    let mut codes = vec![0; mask.cells.len()];
    let mut rendered_slots = Vec::with_capacity(runs.len());
    let clues = ClueRows::new(mask);
    let lookup = arrows.neighbors();
    while let Some(start) = horizontal
        .peek()
        .map(|r| r.start)
        .into_iter()
        .chain(vertical.peek().map(|r| r.start))
        .min()
    {
        let across = horizontal.next_if(|r| r.start == start);
        let down = vertical.next_if(|r| r.start == start);
        let dirs = 2 * u8::from(across.is_some()) + 4 * u8::from(down.is_some());
        let neighborhood = clues.neighborhood(start / mask.cols, start % mask.cols);
        let code = lookup.get(dirs, neighborhood).first()?.code;
        codes[start] = code;
        if let Some(arrow) = arrows.get_code(code) {
            for &direction in &arrow.render_directions {
                if let Some(run) = if direction == 8 { down } else { across } {
                    rendered_slots.push(*run);
                }
            }
        }
    }
    let mut distribution = [0; ANSWER_LENGTH_BUCKETS];
    for run in &runs {
        distribution[run.length] += 1;
    }
    Some(Evaluation {
        mask: mask.clone(),
        runs,
        codes,
        intersections,
        distribution,
        valid: true,
        rendered_slots: rendered_slots.into(),
    })
}
pub fn assign(mask: &Mask, arrows: &ArrowTable) -> Option<Evaluation> {
    RunIndex::new(mask).evaluate(mask, &[], arrows)
}

/** Independent final scan of the materialized arrow codes, including coverage. */
pub fn verify(e: &Evaluation, arrows: &ArrowTable) -> Option<Evaluation> {
    let slots = e.scan_slots(arrows);
    if slots.is_empty()
        || slots.iter().any(|s| s.length > MAX_ANSWER_LENGTH)
        || slots.iter().filter(|s| s.length == 2).count() > 1
    {
        return None;
    }
    let expected = scan(&e.mask);
    if expected.len() != slots.len() || expected.iter().any(|run| !slots.contains(run)) {
        return None;
    }
    let (h, v, counts) = memberships(&e.mask, &slots);
    if counts.iter().any(|&n| n < 2) {
        return None;
    }
    let mut seen = vec![false; slots.len()];
    let mut queue = vec![0];
    seen[0] = true;
    let mut at = 0;
    while at < queue.len() {
        let id = queue[at];
        at += 1;
        for cell in slots[id].cells(e.mask.cols) {
            let other = if slots[id].down { h[cell] } else { v[cell] };
            if other != NONE && !seen[other] {
                seen[other] = true;
                queue.push(other);
            }
        }
    }
    if queue.len() != slots.len()
        || (0..e.mask.cells.len())
            .any(|i| e.mask.cells[i] == LETTER && h[i] == NONE && v[i] == NONE)
    {
        return None;
    }
    let intersections = (0..h.len())
        .filter(|&i| h[i] != NONE && v[i] != NONE)
        .count();
    let mut distribution = [0; ANSWER_LENGTH_BUCKETS];
    for s in &slots {
        distribution[s.length] += 1;
    }
    Some(Evaluation {
        mask: e.mask.clone(),
        runs: slots,
        codes: e.codes.clone(),
        intersections,
        distribution,
        valid: true,
        rendered_slots: Default::default(),
    })
}

#[cfg(test)]
mod connectivity_tests {
    use super::*;

    #[test]
    fn connected_letter_rows_match_independent_cell_walk() {
        let mut rng = Rng(0x989d_abed);
        for (rows, cols) in [(5, 5), (5, 40), (40, 5), (19, 21), (31, 23), (40, 40)] {
            for level in 0..=10 {
                for _ in 0..6 {
                    let mut bits = [0u64; 42];
                    let cells: Vec<u8> = (0..rows * cols)
                        .map(|i| {
                            if rng.int(10) < level {
                                bits[i / cols + 1] |= 1 << (i % cols);
                                LETTER
                            } else {
                                CLUE
                            }
                        })
                        .collect();
                    let mask = Mask { rows, cols, cells };
                    let mut seen = vec![false; rows * cols];
                    let mut queue = Vec::new();
                    if let Some(start) = mask.cells.iter().position(|&kind| kind == LETTER) {
                        seen[start] = true;
                        queue.push(start);
                    }
                    let mut at = 0;
                    while at < queue.len() {
                        let cell = queue[at];
                        at += 1;
                        for (dr, dc) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
                            if let Some(next) = mask.offset(cell, dr, dc) {
                                if !seen[next] && mask.cells[next] == LETTER {
                                    seen[next] = true;
                                    queue.push(next);
                                }
                            }
                        }
                    }
                    let count = mask.cells.iter().filter(|&&v| v == LETTER).count();
                    assert_eq!(
                        connected_letters(&bits, rows),
                        count > 0 && queue.len() == count
                    );
                }
            }
        }
    }
}
