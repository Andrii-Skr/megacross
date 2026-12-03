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
                cells: (0..length)
                    .map(|at| start + at * stride)
                    .collect::<Vec<_>>()
                    .into(),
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
#[derive(Clone, Copy, Default)]
struct LengthCounts {
    total: usize,
    overlong: usize,
    two_letter: usize,
}
impl LengthCounts {
    fn from_runs(runs: &[Run]) -> Self {
        Self {
            total: runs.len(),
            overlong: runs
                .iter()
                .filter(|r| r.cells.len() > MAX_ANSWER_LENGTH)
                .count(),
            two_letter: runs.iter().filter(|r| r.cells.len() == 2).count(),
        }
    }
    fn add(&mut self, other: Self) {
        self.total += other.total;
        self.overlong += other.overlong;
        self.two_letter += other.two_letter;
    }
    fn subtract(&mut self, other: Self) {
        self.total -= other.total;
        self.overlong -= other.overlong;
        self.two_letter -= other.two_letter;
    }
    fn valid(self) -> bool {
        self.overlong == 0 && self.two_letter <= 1
    }
}
pub struct RunIndex {
    horizontal: Vec<Vec<Run>>,
    vertical: Vec<Vec<Run>>,
    horizontal_lengths: Vec<LengthCounts>,
    vertical_lengths: Vec<LengthCounts>,
    lengths: LengthCounts,
}
impl RunIndex {
    pub fn new(mask: &Mask) -> Self {
        let horizontal: Vec<_> = (0..mask.rows).map(|r| scan_line(mask, r, false)).collect();
        let vertical: Vec<_> = (0..mask.cols).map(|c| scan_line(mask, c, true)).collect();
        let horizontal_lengths: Vec<_> = horizontal
            .iter()
            .map(|runs| LengthCounts::from_runs(runs))
            .collect();
        let vertical_lengths: Vec<_> = vertical
            .iter()
            .map(|runs| LengthCounts::from_runs(runs))
            .collect();
        let mut lengths = LengthCounts::default();
        for &line in horizontal_lengths.iter().chain(&vertical_lengths) {
            lengths.add(line);
        }
        Self {
            horizontal,
            vertical,
            horizontal_lengths,
            vertical_lengths,
            lengths,
        }
    }
    pub fn runs(&self, mask: &Mask, changed: &[usize]) -> Vec<Run> {
        let mut rows = vec![false; mask.rows];
        let mut cols = vec![false; mask.cols];
        for &i in changed {
            rows[i / mask.cols] = true;
            cols[i % mask.cols] = true;
        }
        let mut result = Vec::new();
        for (r, runs) in self.horizontal.iter().enumerate() {
            if rows[r] {
                result.extend(scan_line(mask, r, false));
            } else {
                result.extend(runs.iter().cloned());
            }
        }
        let mut vertical = Vec::new();
        for (c, runs) in self.vertical.iter().enumerate() {
            if cols[c] {
                vertical.extend(scan_line(mask, c, true));
            } else {
                vertical.extend(runs.iter().cloned());
            }
        }
        vertical.sort_unstable_by_key(|s| s.start);
        result.extend(vertical);
        result
    }
    /// Reject impossible lengths before cloning or sorting unaffected runs.
    pub fn checked_runs(&self, mask: &Mask, changed: &[usize]) -> Option<Vec<Run>> {
        if changed.is_empty() {
            return self.lengths.valid().then(|| self.runs(mask, changed));
        }
        let mut rows = vec![false; mask.rows];
        let mut cols = vec![false; mask.cols];
        for &i in changed {
            rows[i / mask.cols] = true;
            cols[i % mask.cols] = true;
        }
        let mut lengths = self.lengths;
        let mut vertical_count = self
            .vertical_lengths
            .iter()
            .map(|line| line.total)
            .sum::<usize>();
        // Remove every old changed line before examining new violations: a
        // later changed line may remove an old two-letter or overlong word.
        for (r, &changed) in rows.iter().enumerate() {
            if changed {
                lengths.subtract(self.horizontal_lengths[r]);
            }
        }
        for (c, &changed) in cols.iter().enumerate() {
            if changed {
                lengths.subtract(self.vertical_lengths[c]);
                vertical_count -= self.vertical_lengths[c].total;
            }
        }
        if !lengths.valid() {
            return None;
        }
        let mut horizontal = Vec::new();
        for (r, &changed) in rows.iter().enumerate() {
            if changed {
                let runs = scan_line(mask, r, false);
                lengths.add(LengthCounts::from_runs(&runs));
                if !lengths.valid() {
                    return None;
                }
                horizontal.push((r, runs));
            }
        }
        let mut vertical = Vec::new();
        for (c, &changed) in cols.iter().enumerate() {
            if changed {
                let runs = scan_line(mask, c, true);
                lengths.add(LengthCounts::from_runs(&runs));
                if !lengths.valid() {
                    return None;
                }
                vertical_count += runs.len();
                vertical.push((c, runs));
            }
        }
        let mut result = Vec::with_capacity(lengths.total);
        let mut horizontal = horizontal.into_iter().peekable();
        for (r, runs) in self.horizontal.iter().enumerate() {
            if horizontal.peek().is_some_and(|(line, _)| *line == r) {
                result.extend(horizontal.next().unwrap().1);
            } else {
                result.extend(runs.iter().cloned());
            }
        }
        let mut vertical = vertical.into_iter().peekable();
        let mut vertical_runs = Vec::with_capacity(vertical_count);
        for (c, runs) in self.vertical.iter().enumerate() {
            if vertical.peek().is_some_and(|(line, _)| *line == c) {
                vertical_runs.extend(vertical.next().unwrap().1);
            } else {
                vertical_runs.extend(runs.iter().cloned());
            }
        }
        vertical_runs.sort_unstable_by_key(|s| s.start);
        result.extend(vertical_runs);
        Some(result)
    }
    pub fn commit(&mut self, mask: &Mask, changed: &[usize]) {
        let mut rows = vec![false; mask.rows];
        let mut cols = vec![false; mask.cols];
        for &i in changed {
            rows[i / mask.cols] = true;
            cols[i % mask.cols] = true;
        }
        for (r, changed) in rows.iter().enumerate() {
            if *changed {
                self.lengths.subtract(self.horizontal_lengths[r]);
                self.horizontal[r] = scan_line(mask, r, false);
                self.horizontal_lengths[r] = LengthCounts::from_runs(&self.horizontal[r]);
                self.lengths.add(self.horizontal_lengths[r]);
            }
        }
        for (c, changed) in cols.iter().enumerate() {
            if *changed {
                self.lengths.subtract(self.vertical_lengths[c]);
                self.vertical[c] = scan_line(mask, c, true);
                self.vertical_lengths[c] = LengthCounts::from_runs(&self.vertical[c]);
                self.lengths.add(self.vertical_lengths[c]);
            }
        }
    }
}
pub fn membership_ids(mask: &Mask, runs: &[Run]) -> (Vec<usize>, Vec<usize>) {
    let mut h = vec![NONE; mask.cells.len()];
    let mut v = h.clone();
    for (id, run) in runs.iter().enumerate() {
        for &i in run.cells.iter() {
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
pub fn matching_arrows<'a>(arrows: &'a ArrowTable, dirs: &[u8]) -> impl Iterator<Item = &'a Arrow> {
    arrows.matching(dirs)
}
pub fn fits(mask: &Mask, start: usize, arrow: &Arrow) -> bool {
    arrow.offsets.iter().all(|p| {
        mask.offset(start, p[0], p[1])
            .is_some_and(|i| mask.cells[i] == CLUE)
    })
}
pub fn first_code(mask: &Mask, start: usize, dirs: &[u8], arrows: &ArrowTable) -> Option<u16> {
    matching_arrows(arrows, dirs)
        .find(|a| fits(mask, start, a))
        .map(|a| a.code)
}
pub fn evaluate(mask: &Mask, input: Vec<Run>, arrows: &ArrowTable) -> Option<Evaluation> {
    let runs = input;
    if runs.iter().any(|r| r.cells.len() > MAX_ANSWER_LENGTH)
        || runs.iter().filter(|r| r.cells.len() == 2).count() > 1
    {
        return None;
    }
    let (h, v, counts) = memberships(mask, &runs);
    if runs.is_empty() || counts.iter().any(|&count| count < 2) {
        return None;
    }
    let mut seen = vec![false; runs.len()];
    let mut queue = vec![0];
    seen[0] = true;
    let mut at = 0;
    while at < queue.len() {
        let run = &runs[queue[at]];
        at += 1;
        for &i in run.cells.iter() {
            let other = if run.down { h[i] } else { v[i] };
            if other != NONE && !seen[other] {
                seen[other] = true;
                queue.push(other);
            }
        }
    }
    if queue.len() != runs.len() {
        return None;
    }
    let mut intersections = 0;
    for i in 0..mask.cells.len() {
        if mask.cells[i] == LETTER && h[i] == NONE && v[i] == NONE {
            return None;
        }
        if h[i] != NONE && v[i] != NONE {
            intersections += 1;
        }
    }
    let mut starts = vec![0u8; mask.cells.len()];
    for run in &runs {
        starts[run.start] |= if run.down { 2 } else { 1 };
    }
    let mut codes = vec![0; mask.cells.len()];
    for (i, flags) in starts.into_iter().enumerate() {
        let dirs: &[u8] = match flags {
            0 => continue,
            1 => &[6],
            2 => &[8],
            _ => &[6, 8],
        };
        codes[i] = first_code(mask, i, dirs, arrows)?;
    }
    let mut distribution = [0; ANSWER_LENGTH_BUCKETS];
    for run in &runs {
        distribution[run.cells.len()] += 1;
    }
    // `runs` contains every maximal geometric word. Reuse those immutable cell
    // buffers for the rendered-slot cache, while retaining the independent
    // scan_slots() path used by final verification. The membership check also
    // preserves arrows that render a direction absent at this start.
    let mut rendered_slots = Vec::new();
    for (start, &code) in codes.iter().enumerate() {
        if code == 0 {
            continue;
        }
        let Some(arrow) = arrows.get_code(code) else {
            continue;
        };
        for &dir in &arrow.render_directions {
            let id = if dir == 8 { v[start] } else { h[start] };
            if id != NONE && runs[id].start == start {
                rendered_slots.push(runs[id].clone());
            }
        }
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
    evaluate(mask, scan(mask), arrows)
}

/** Independent final scan of the materialized arrow codes, including coverage. */
pub fn verify(e: &Evaluation, arrows: &ArrowTable) -> Option<Evaluation> {
    let slots = e.scan_slots(arrows);
    if slots.is_empty()
        || slots.iter().any(|s| s.cells.len() > MAX_ANSWER_LENGTH)
        || slots.iter().filter(|s| s.cells.len() == 2).count() > 1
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
        for &cell in slots[id].cells.iter() {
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
        distribution[s.cells.len()] += 1;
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
