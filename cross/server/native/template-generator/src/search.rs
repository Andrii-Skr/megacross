use crate::{geometry, matching, model::*, quality, repair, topology};
use std::borrow::Cow;
use std::collections::{HashMap, HashSet, VecDeque};
use std::hash::{Hash, Hasher};
use std::sync::{Arc, OnceLock};
use std::time::Instant;

fn without_pictures(request: &Request) -> bool {
    match &request.pictures {
        Pictures::Auto { count } => *count == 0,
        Pictures::Manual { items } => items.is_empty(),
        Pictures::Fixed { items } => items.is_empty(),
    }
}

fn prefer_easier_fill(request: &Request) -> bool {
    request.cols == 31
        && request.rows == 23
        && request.cutout_preset_id == "none"
        && without_pictures(request)
}

fn supports_open_layout_seed(request: &Request) -> bool {
    let short_edge = request.rows.min(request.cols);
    let long_edge = request.rows.max(request.cols);
    let thin = (10..=14).contains(&short_edge) && long_edge * 2 >= short_edge * 5;
    let medium = matches!((short_edge, long_edge), (14, 19) | (15, 21));
    (thin || medium) && request.cutout_preset_id == "none" && without_pictures(request)
}

fn supports_small_edge_cutout(rows: usize, cols: usize) -> bool {
    (14..=24).contains(&rows) && (14..=24).contains(&cols) && (250..=420).contains(&(rows * cols))
}

fn small_edge_cutout_area(
    rows: usize,
    cols: usize,
    cells: impl Iterator<Item = usize>,
) -> Option<usize> {
    if !supports_small_edge_cutout(rows, cols) {
        return None;
    }
    let mut area = 0;
    let mut touches_edge = false;
    for cell in cells {
        area += 1;
        let (r, c) = (cell / cols, cell % cols);
        touches_edge |= r == 0 || c == 0 || r + 1 == rows || c + 1 == cols;
    }
    (touches_edge && area * 20 <= rows * cols).then_some(area)
}

fn supports_small_fixed_corner_seed(request: &Request) -> bool {
    let (rows, cols) = (request.rows, request.cols);
    if (cols, rows) != (21, 19) || !without_pictures(request) {
        return false;
    }
    request.cutout_cells.as_ref().is_some_and(|cutout| {
        cutout.len() == 12 && cutout.iter().all(|&[r, c]| r >= rows - 2 && c >= cols - 6)
    })
}

fn supports_distant_moves(mask: &Mask, photos: &[Picture]) -> bool {
    mask.rows.min(mask.cols) >= 19
        && (photos.is_empty()
            || (photos.len() >= 2 && photos.iter().all(|p| p.width == 3 && p.height == 3)))
}

fn fill_complexity_penalty(e: &Evaluation) -> f64 {
    let area = e.mask.cells.len().max(1) as f64;
    let long_words: usize = e.distribution[7..].iter().sum();
    // Normalize by area so extra slots cannot hide a larger number of long words.
    4.0 * (e.intersections as f64 / area - 0.57).max(0.0)
        + 8.0 * (long_words as f64 / area - 0.05).max(0.0)
}

fn record_elapsed(d: &mut Diagnostics, name: &str, started: Option<Instant>) {
    if let Some(started) = started {
        *d.entry(name.into()).or_default() += started.elapsed().as_secs_f64() * 1000.0;
    }
}
#[derive(Clone)]
struct State {
    gap: isize,
    bad: usize,
    target: usize,
    supply: usize,
    edge: usize,
    matching_possible: bool,
    feasibility: usize,
    score: OnceLock<f64>,
}
#[derive(Clone)]
struct Trial {
    e: Evaluation,
    state: State,
    diagnostic: matching::Diagnostic,
}
#[derive(Clone)]
struct Move {
    changes: Vec<usize>,
    trial: Arc<Trial>,
    score: f64,
}
#[derive(Clone)]
enum CachedTrial {
    Evaluated(Arc<Trial>),
    // A wider cutoff may permit this move. Only invalid topology is rejected
    // for every cutoff, represented by infinity.
    Rejected(f64),
}
/// The digest locates a bucket. Equality still checks every cell.
#[derive(Clone, Eq, PartialEq)]
struct GeometryKey<'a>(u64, Cow<'a, [u8]>);
impl Hash for GeometryKey<'_> {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.0.hash(state);
    }
}
struct Search<'a> {
    base_hash: u64,
    input: &'a Input,
    pictures: &'a [Picture],
    photos: Vec<bool>,
    resource_or_letter_cells: usize,
    control: &'a Control,
    d: &'a mut Diagnostics,
    visited: HashSet<GeometryKey<'static>>,
    cache: HashMap<GeometryKey<'static>, CachedTrial>,
    order: VecDeque<GeometryKey<'static>>,
    matching_cache: matching::MatchingCache,
}
impl Search<'_> {
    fn weights(&self) -> Option<&std::collections::BTreeMap<usize, f64>> {
        if self.input.dictionary_counts.is_some() {
            self.input.weights.as_ref()
        } else {
            None
        }
    }
    fn inspect(&mut self, e: Evaluation, cutoff: f64) -> Option<Arc<Trial>> {
        if !e.valid || self.control.stopped() {
            return None;
        }
        let supply = quality::supply(&e, self.input.dictionary_counts.as_ref(), self.weights());
        let slots = e.slots(&self.input.arrows);
        let edge = quality::edges(&e, &self.photos, slots).deficit;
        // Fixed photos consume one clue resource each. Every other clue cell
        // contributes one. The remaining terms in feasibility and quality
        // are nonnegative, regardless of the bounded matching result.
        let letter_occurrences = e
            .distribution
            .iter()
            .enumerate()
            .map(|(length, count)| length * count)
            .sum::<usize>();
        let letters = letter_occurrences - e.intersections;
        let resources = self.resource_or_letter_cells - letters;
        let base = 4 * edge + slots.len().abs_diff(resources) + 5 * supply;
        if base as f64 >= cutoff {
            return None;
        }
        let matching_started = self.input.profile.then(Instant::now);
        let hits_before = self.matching_cache.hits;
        let own = matching::diagnose_below(
            &e,
            self.pictures,
            &self.input.arrows,
            self.control,
            Some(&mut self.matching_cache),
            cutoff - base as f64,
        );
        bump(
            self.d,
            "matchingCacheHits",
            self.matching_cache.hits - hits_before,
        );
        record_elapsed(self.d, "matchingMs", matching_started);
        let own = own?;
        debug_assert_eq!(resources, own.resources);
        bump(self.d, "matchingSearchNodes", own.choices);
        if !own.exhaustive {
            bump(self.d, "matchingBudgetExhaustions", 1);
        }
        let gap = own.answers as isize - own.resources as isize;
        let feasibility =
            4 * edge + gap.unsigned_abs() + 5 * own.bad + 3 * own.unmatched + 5 * supply;
        Some(Arc::new(Trial {
            e,
            state: State {
                gap,
                bad: own.bad,
                target: double_target(own.answers),
                supply,
                edge,
                matching_possible: !own.exhaustive || own.unmatched == 0,
                feasibility,
                score: OnceLock::new(),
            },
            diagnostic: own,
        }))
    }
    fn score(&mut self, trial: &Trial) -> f64 {
        *trial.state.score.get_or_init(|| {
            let quality_started = self.input.profile.then(Instant::now);
            let q = quality::with_photos(
                &trial.e,
                self.pictures,
                self.weights(),
                &self.input.arrows,
                &self.photos,
            );
            record_elapsed(self.d, "qualityMs", quality_started);
            let feasibility = trial.state.feasibility as f64;
            let strength = if self.input.request.cutout_preset_id == "opposite-edge-bites" {
                1.0
            } else {
                3.0
            };
            let quality_score = if prefer_easier_fill(&self.input.request) {
                q.quality_score + fill_complexity_penalty(&trial.e)
            } else {
                q.quality_score
            };
            feasibility + 8.0 * quality_score * (5.0 / (5.0 + feasibility)) * strength / 3.0
        })
    }
    fn below(&mut self, trial: &Trial, cutoff: f64) -> Option<f64> {
        // Every quality component is nonnegative, so feasibility is an exact
        // lower bound on the final score. Keep the trial cached: a later uphill
        // move can use a wider cutoff and must be able to materialize its score.
        if trial.state.feasibility as f64 >= cutoff {
            return None;
        }
        let score = self.score(trial);
        (score < cutoff).then_some(score)
    }
    fn evaluate(
        &mut self,
        m: &Mask,
        index: &topology::RunIndex,
        changed: &[usize],
        cutoff: f64,
    ) -> Option<Arc<Trial>> {
        if self.control.stopped() {
            return None;
        }
        let key = GeometryKey(
            index.changed_hash(self.base_hash, m, changed),
            Cow::Borrowed(m.cells.as_slice()),
        );
        if self.visited.contains(&key) {
            return None;
        }
        let existing = match self.cache.get(&key) {
            Some(CachedTrial::Evaluated(trial)) => {
                bump(self.d, "cacheHits", 1);
                return Some(trial.clone());
            }
            Some(CachedTrial::Rejected(bound)) if cutoff <= *bound => {
                bump(self.d, "cacheHits", 1);
                return None;
            }
            Some(CachedTrial::Rejected(_)) => true,
            None => false,
        };
        let topology_started = self.input.profile.then(Instant::now);
        let evaluation = index.evaluate(m, changed, &self.input.arrows);
        record_elapsed(self.d, "topologyMs", topology_started);
        let rejected = if evaluation.is_none() {
            f64::INFINITY
        } else {
            cutoff
        };
        let result = evaluation.and_then(|e| self.inspect(e, cutoff));
        let key = GeometryKey(key.0, Cow::Owned(m.cells.clone()));
        if !existing && self.cache.len() >= 512 {
            if let Some(old) = self.order.pop_front() {
                self.cache.remove(&old);
            }
        }
        if !existing {
            self.order.push_back(key.clone());
        }
        let entry = result
            .clone()
            .map_or(CachedTrial::Rejected(rejected), CachedTrial::Evaluated);
        self.cache.insert(key, entry);
        bump(self.d, "evaluations", 1);
        result
    }
    fn singles(
        &mut self,
        m: &mut Mask,
        index: &topology::RunIndex,
        cells: &[usize],
        score: f64,
        uphill: bool,
    ) -> Option<Move> {
        let mut best: Option<Move> = None;
        for &i in cells {
            if self.control.stopped() {
                break;
            }
            let cutoff = score + if uphill { 8.0 } else { 0.0 };
            let cutoff = best.as_ref().map_or(cutoff, |best| cutoff.min(best.score));
            m.flip(i);
            let trial = self.evaluate(m, index, &[i], cutoff);
            m.flip(i);
            if let Some(trial) = trial {
                if let Some(trial_score) = self.below(&trial, cutoff) {
                    best = Some(Move {
                        changes: vec![i],
                        trial,
                        score: trial_score,
                    });
                }
            }
        }
        best
    }
    fn compound_singles(
        &mut self,
        mask: &mut Mask,
        index: &topology::RunIndex,
        cells: &[usize],
        current: &Trial,
        score: f64,
    ) -> Option<Move> {
        // A promising cell in a different part of the grid can resolve an
        // independent conflict in the same balancing step.
        let complementary = current.state.feasibility <= 16;
        let classes = if complementary { 3 } else { 1 };
        let mut regions = vec![Vec::new(); 4 * classes];
        for &cell in cells {
            let row_half = 2 * (cell / mask.cols) / mask.rows;
            let col_half = 2 * (cell % mask.cols) / mask.cols;
            let direction = if complementary {
                (slot_resource_delta(mask, cell).signum() + 1) as usize
            } else {
                0
            };
            regions[(2 * row_half + col_half) * classes + direction].push(cell);
        }
        // The large-board balancing budget admits more steps. Take the
        // first improving batch from each region there to bound the cost.
        let chunk_size = if mask.cells.len() >= LARGE_TEMPLATE_AREA {
            12
        } else {
            usize::MAX
        };
        let winners: Vec<Move> = regions
            .iter()
            .filter_map(|region| {
                region
                    .chunks(chunk_size)
                    .find_map(|part| self.singles(mask, index, part, score, complementary))
            })
            .collect();
        let mut best = winners
            .iter()
            .filter(|item| item.score < score)
            .min_by(|a, b| a.score.total_cmp(&b.score))
            .cloned();
        if complementary {
            // A removal and an insertion can restore the resource balance
            // even when either change alone made the single score worse.
            let mut pairs = Vec::new();
            for (i, first) in winners.iter().enumerate() {
                for second in &winners[i + 1..] {
                    let first_gap = first.trial.state.gap;
                    let second_gap = second.trial.state.gap;
                    let gap = current.state.gap;
                    let combined = (first_gap + second_gap - gap).unsigned_abs();
                    let projected = first.score + second.score - score
                        + combined as f64
                        + gap.unsigned_abs() as f64
                        - first_gap.unsigned_abs() as f64
                        - second_gap.unsigned_abs() as f64;
                    pairs.push((projected, [first.changes[0], second.changes[0]]));
                }
            }
            pairs.sort_by(|a, b| a.0.total_cmp(&b.0));
            for (_, changes) in pairs.into_iter().take(12) {
                self.improve_compound(mask, index, &changes, score, &mut best);
            }
        } else {
            // There is at most one shortlisted move per quadrant. Check at
            // most eleven combined masks in addition to their singles.
            let mut ordered = winners;
            ordered.sort_by(|a, b| a.score.total_cmp(&b.score));
            for subset in (1usize..1usize << ordered.len()).rev() {
                if subset.count_ones() < 2 {
                    continue;
                }
                let changes: Vec<_> = ordered
                    .iter()
                    .enumerate()
                    .filter_map(|(i, item)| (subset & (1 << i) != 0).then_some(item.changes[0]))
                    .collect();
                self.improve_compound(mask, index, &changes, score, &mut best);
            }
        }
        best
    }

    fn improve_compound(
        &mut self,
        mask: &mut Mask,
        index: &topology::RunIndex,
        changes: &[usize],
        score: f64,
        best: &mut Option<Move>,
    ) {
        if self.control.stopped() {
            return;
        }
        let cutoff = best.as_ref().map_or(score, |item| item.score);
        for &cell in changes {
            mask.flip(cell);
        }
        let trial = self.evaluate(mask, index, changes, cutoff);
        for &cell in changes {
            mask.flip(cell);
        }
        if let Some(trial) = trial {
            if let Some(trial_score) = self.below(&trial, cutoff) {
                *best = Some(Move {
                    changes: changes.to_vec(),
                    trial,
                    score: trial_score,
                });
            }
        }
    }
    fn regional(
        &mut self,
        m: &mut Mask,
        index: &topology::RunIndex,
        cells: &[usize],
        focus: &[usize],
        rng: &mut Rng,
        score: f64,
    ) -> Option<Move> {
        let mut allowed = vec![false; m.cells.len()];
        for &i in cells {
            allowed[i] = m.cells[i] != CUTOUT;
        }
        let anchors = if focus.is_empty() { cells } else { focus };
        if cells.is_empty() || anchors.is_empty() {
            return None;
        }
        let shapes = [(2, 3), (3, 2), (3, 3)];
        let offset = rng.int(3);
        let mut seen = HashSet::new();
        let mut trials = 0;
        let mut best: Option<Move> = None;
        for region in 0..6 {
            if trials >= 384 || self.control.stopped() {
                break;
            }
            let (height, width) = shapes[(region + offset) % 3];
            let anchor = anchors[rng.int(anchors.len())];
            let top = ((anchor / m.cols) as isize - rng.int(height) as isize)
                .clamp(0, m.rows.saturating_sub(height) as isize) as usize;
            let left = ((anchor % m.cols) as isize - rng.int(width) as isize)
                .clamp(0, m.cols.saturating_sub(width) as isize) as usize;
            let mut freed = Vec::new();
            for r in top..m.rows.min(top + height) {
                for c in left..m.cols.min(left + width) {
                    let i = r * m.cols + c;
                    if allowed[i] {
                        freed.push(i);
                    }
                }
            }
            if freed.len() < 3 || !seen.insert(freed.clone()) {
                continue;
            }
            let previous: Vec<_> = freed.iter().map(|&i| m.cells[i]).collect();
            for assignment in 1..(1usize << freed.len()) {
                if trials >= 384 || self.control.stopped() {
                    break;
                }
                let bits = assignment ^ (assignment >> 1);
                let mut changes = Vec::new();
                for (id, &i) in freed.iter().enumerate() {
                    m.cells[i] = previous[id];
                    if bits & (1 << id) != 0 {
                        m.flip(i);
                        changes.push(i);
                    }
                }
                if changes.len() < 3 {
                    continue;
                }
                trials += 1;
                let cutoff = best.as_ref().map(|best| best.score).unwrap_or(score);
                if let Some(trial) = self.evaluate(m, index, &freed, cutoff) {
                    if let Some(trial_score) = self.below(&trial, cutoff) {
                        best = Some(Move {
                            changes,
                            trial,
                            score: trial_score,
                        });
                    }
                }
            }
            for (id, &i) in freed.iter().enumerate() {
                m.cells[i] = previous[id];
            }
        }
        bump(self.d, "regionalRepairCalls", 1);
        bump(self.d, "regionalRepairTrials", trials);
        best
    }
}
/// Geometric change in (word count - clue resources) when a single
/// cell flips. This only ranks moves; their full topology and matching
/// are evaluated together before selection.
fn slot_resource_delta(mask: &Mask, cell: usize) -> isize {
    let mut delta = 1;
    for (dr, dc) in [(0, 1), (1, 0)] {
        let before = mask
            .offset(cell, -dr, -dc)
            .filter(|&i| mask.cells[i] == LETTER);
        let after = mask
            .offset(cell, dr, dc)
            .filter(|&i| mask.cells[i] == LETTER);
        let before_two = before
            .and_then(|i| mask.offset(i, -dr, -dc))
            .is_some_and(|i| mask.cells[i] == LETTER);
        let after_two = after
            .and_then(|i| mask.offset(i, dr, dc))
            .is_some_and(|i| mask.cells[i] == LETTER);
        // Joining two singleton neighbours creates one word. A neighbouring
        // run of two or more was already counted before the insertion.
        delta += isize::from(before.is_some() || after.is_some())
            - isize::from(before_two)
            - isize::from(after_two);
    }
    if mask.cells[cell] == LETTER {
        -delta
    } else {
        delta
    }
}
fn balance(
    built: &geometry::Built,
    input: &Input,
    rng: &mut Rng,
    d: &mut Diagnostics,
    control: &Control,
) -> Option<(Evaluation, usize)> {
    let mut m = built.mask.clone();
    if topology::assign(&m, &input.arrows).is_none()
        && !repair::repair(&mut m, &built.pictures, rng, &input.arrows, control)
    {
        bump(d, "repairRejected", 1);
        return None;
    }
    let weights = if input.dictionary_counts.is_some() {
        input.weights.as_ref()
    } else {
        None
    };
    let initial = topology::assign(&m, &input.arrows)?;
    let mut index = topology::RunIndex::new(&m);
    let area = m.cells.len();
    let usual_iterations = balance_iteration_budget(area);
    let cutout_area = if input.optimal_geometry && single_supported_photo(&input.request) {
        small_edge_cutout_area(
            m.rows,
            m.cols,
            m.cells
                .iter()
                .enumerate()
                .filter_map(|(i, &cell)| (cell == CUTOUT).then_some(i)),
        )
    } else {
        None
    };
    let repair_area = cutout_area
        .map(|cutout_area| area - cutout_area)
        .or_else(|| {
            (input.optimal_geometry && supports_open_layout_seed(&input.request)).then_some(area)
        });
    let iterations = repair_area.map_or(usual_iterations, |repair_area| {
        usual_iterations.max(repair_area.div_ceil(4))
    });
    let limit = (area as f64 * 0.22).ceil().clamp(50.0, 200.0) as usize;
    let collar = geometry::photo_margin(&m, &built.pictures);
    let mut s = Search {
        base_hash: 0,
        input,
        pictures: &built.pictures,
        photos: geometry::photo_cells(&m, &built.pictures),
        resource_or_letter_cells: m.cells.iter().filter(|&&c| c != CUTOUT).count()
            - built
                .pictures
                .iter()
                .map(|p| p.width * p.height - 1)
                .sum::<usize>(),
        control,
        d,
        visited: HashSet::new(),
        cache: HashMap::new(),
        order: VecDeque::new(),
        matching_cache: Default::default(),
    };
    let mut current = s.inspect(initial, f64::INFINITY)?;
    s.visited
        .insert(GeometryKey(s.base_hash, Cow::Owned(m.cells.clone())));
    let mut fallback = None;
    let mut fallback_score = f64::INFINITY;
    let mut best_seen = s.score(&current);
    let mut stagnant = 0;
    let mut noise: f64 = 0.0;
    let mut regional_calls = 0;
    let mut regional_count = 0;
    // Distant edits can balance independent clue resources on a broad board,
    // including the separate resources around several compact photo areas.
    let compound = input.optimal_geometry && supports_distant_moves(&m, &built.pictures);
    for iteration in 0..=iterations {
        if control.stopped() {
            return None;
        }
        bump(s.d, "balanceIterations", 1);
        let score = s.score(&current);
        let state = &current.state;
        if state.gap == 0
            && state.bad == 0
            && state.supply == 0
            && state.edge == 0
            && state.matching_possible
        {
            if let Some(matched) =
                matching::assign_unique(&current.e, &built.pictures, &input.arrows, control)
            {
                if geometry::verify_pictures(
                    &matched.mask,
                    &built.pictures,
                    input.request.pictures.fixed().is_some(),
                ) {
                    if let Some(verified) = topology::verify(&matched, &input.arrows) {
                        let doubles = matching::diagnose(
                            &matched,
                            &built.pictures,
                            &input.arrows,
                            control,
                            None,
                        )
                        .doubles;
                        let minimum = if state.target == 0 {
                            0
                        } else {
                            1.max(state.target - 1)
                        };
                        let short_limit = (verified.runs.len() as f64
                            * 0.06f64.max(weight(weights, 3) * 2.0 + 0.03))
                        .ceil() as usize
                            + 1;
                        if doubles >= minimum
                            && (weights.is_none() || verified.distribution[3] <= short_limit)
                        {
                            return Some((verified, regional_count));
                        }
                        if score < fallback_score {
                            fallback = Some((verified, regional_count));
                            fallback_score = score;
                        }
                    }
                }
            }
        }
        // Continue only for a near-feasible mask if the original allowance
        // ran out without a verified fallback. The existing deadline governs
        // both stages.
        if iteration == iterations
            || iteration == usual_iterations && (fallback.is_some() || state.feasibility > 60)
        {
            bump(s.d, "balanceIterationLimitStops", 1);
            break;
        }
        let mut cells: Vec<_> = (0..area)
            .filter(|&i| m.cells[i] != CUTOUT && !collar[i])
            .collect();
        let sampled = limit.min(cells.len());
        for i in 0..sampled {
            let j = i + rng.int(cells.len() - i);
            cells.swap(i, j);
        }
        let mut focus = current.diagnostic.focus.clone();
        if state.edge > 0 {
            let slots = current.e.slots(&input.arrows);
            let photos = geometry::photo_cells(&m, &built.pictures);
            let edge = quality::edges(&current.e, &photos, slots);
            if edge.top_eligible && edge.top_along == 0 {
                focus.extend(1..m.cols - 1);
            }
            if edge.left_eligible && edge.left_along == 0 {
                focus.extend((1..m.rows - 1).map(|r| r * m.cols));
            }
        }
        let mut near_focus = vec![false; area];
        for &f in &focus {
            for dr in -2..=2 {
                for dc in -2..=2 {
                    if let Some(i) = m.offset(f, dr, dc) {
                        near_focus[i] = true;
                    }
                }
            }
        }
        cells.sort_by_key(|&i| !near_focus[i]);
        let mut best = None;
        for part in [&cells[..sampled], &cells[sampled..]] {
            best = if compound {
                s.compound_singles(&mut m, &index, part, &current, score)
            } else {
                s.singles(&mut m, &index, part, score, false)
            };
            if best.is_some() {
                break;
            }
        }
        if best.is_none() {
            let mut mutable = vec![false; area];
            for &i in &cells {
                mutable[i] = true;
            }
            for &i in cells.iter().take(60) {
                for (dr, dc) in [(1, 0), (0, 1), (1, 1)] {
                    if control.stopped() {
                        return None;
                    }
                    let Some(j) = m.offset(i, dr, dc) else {
                        continue;
                    };
                    if !mutable[j] {
                        continue;
                    }
                    m.flip(i);
                    m.flip(j);
                    let cutoff = best.as_ref().map_or(score, |best| score.min(best.score));
                    let trial = s.evaluate(&m, &index, &[i, j], cutoff);
                    m.flip(i);
                    m.flip(j);
                    if let Some(trial) = trial {
                        if let Some(trial_score) = s.below(&trial, cutoff) {
                            best = Some(Move {
                                changes: vec![i, j],
                                trial,
                                score: trial_score,
                            });
                        }
                    }
                }
            }
        }
        if best.is_none() && input.regional_repair && regional_calls < 2 {
            regional_calls += 1;
            best = s.regional(&mut m, &index, &cells, &focus, rng, score);
            if best.is_some() {
                regional_count += 1;
                bump(s.d, "regionalRepairMoves", 1);
            }
        }
        if best.is_none() && input.adaptive_search && noise > 0.0 && rng.next() < noise {
            for &i in cells.iter().take(sampled) {
                m.flip(i);
                let trial = s.evaluate(&m, &index, &[i], score + 8.0);
                m.flip(i);
                if let Some(trial) = trial {
                    if let Some(trial_score) = s.below(&trial, score + 8.0) {
                        best = Some(Move {
                            changes: vec![i],
                            trial,
                            score: trial_score,
                        });
                        break;
                    }
                }
            }
        }
        if best.is_none() {
            best = s.singles(&mut m, &index, &cells[..sampled], score, true);
        }
        let Some(best) = best else {
            break;
        };
        for &i in &best.changes {
            m.flip(i);
        }
        s.base_hash = index.changed_hash(s.base_hash, &m, &best.changes);
        index.commit(&m, &best.changes);
        s.visited
            .insert(GeometryKey(s.base_hash, Cow::Owned(m.cells.clone())));
        current = best.trial;
        if best.score < best_seen {
            best_seen = best.score;
            stagnant = 0;
            noise *= 0.9;
        } else {
            stagnant += 1;
        }
        if input.adaptive_search && stagnant >= 12 {
            noise = (noise + (1.0 - noise) * 0.2).min(0.5);
            stagnant = 0;
        }
    }
    if fallback.is_none() {
        bump(s.d, "balanceRejected", 1);
        s.d.insert("lastGap".into(), current.state.gap as f64);
        s.d.insert("lastBad".into(), current.state.bad as f64);
        let score = s.score(&current);
        s.d.insert("lastScore".into(), score);
        let own = matching::diagnose(&current.e, &built.pictures, &input.arrows, control, None);
        s.d.insert("lastUnmatched".into(), own.unmatched as f64);
    }
    fallback
}
pub fn variants(mask: &Mask) -> Vec<String> {
    let mut result = Vec::new();
    for transpose in [false, true] {
        if transpose && mask.rows != mask.cols {
            continue;
        }
        for fr in [false, true] {
            for fc in [false, true] {
                let mut data = String::new();
                for r in 0..mask.rows {
                    if r > 0 {
                        data.push('/');
                    }
                    for c in 0..mask.cols {
                        let rr = if fr { mask.rows - 1 - r } else { r };
                        let cc = if fc { mask.cols - 1 - c } else { c };
                        let i = if transpose {
                            cc * mask.cols + rr
                        } else {
                            rr * mask.cols + cc
                        };
                        data.push(mask.cells[i] as char);
                    }
                }
                result.push(data);
            }
        }
    }
    result
}
pub fn fingerprint(mask: &Mask) -> String {
    variants(mask).into_iter().min().unwrap_or_default()
}
pub fn distance(left: &str, right: &str) -> f64 {
    let rows: Vec<_> = right.split('/').collect();
    let cols = rows.first().map_or(0, |r| r.len());
    let l: Vec<_> = left.split('/').collect();
    if l.len() != rows.len() || l.iter().zip(&rows).any(|(a, b)| a.len() != b.len()) {
        return 1.0;
    }
    let mask = Mask {
        rows: rows.len(),
        cols,
        cells: rows.iter().flat_map(|s| s.bytes()).collect(),
    };
    variants(&mask)
        .iter()
        .map(|v| {
            let mut union = 0;
            let mut diff = 0;
            for (a, b) in left.bytes().zip(v.bytes()) {
                if a == b'/' {
                    continue;
                }
                if a == CLUE || b == CLUE || a != b {
                    union += 1;
                }
                if a != b {
                    diff += 1;
                }
            }
            diff as f64 / union.max(1) as f64
        })
        .fold(1.0, f64::min)
}

pub fn too_similar(left: &str, right: &str, rows: usize, cols: usize) -> bool {
    const MIN_DISTANCE: f64 = 0.12;
    let mut other_rows = right.split('/');
    if !(0..rows).all(|_| other_rows.next().is_some_and(|row| row.len() == cols))
        || other_rows.next().is_some()
    {
        return false;
    }
    // Generated fingerprints are ASCII with the supplied dimensions. Preserve
    // the old comparison for legacy strings with non-ASCII bytes.
    if !right.is_ascii() {
        return distance(left, right) < MIN_DISTANCE;
    }
    let left = left.as_bytes();
    let right = right.as_bytes();
    let stride = cols + 1;
    let area = rows * cols;
    let enough_differences = (MIN_DISTANCE * area as f64).ceil() as usize;
    for transpose in [false, true] {
        if transpose && rows != cols {
            continue;
        }
        for flip_rows in [false, true] {
            'orientation: for flip_cols in [false, true] {
                let mut different = 0;
                let mut union = 0;
                for r in 0..rows {
                    let rr = if flip_rows { rows - 1 - r } else { r };
                    for c in 0..cols {
                        let cc = if flip_cols { cols - 1 - c } else { c };
                        let rhs = if transpose {
                            cc * stride + rr
                        } else {
                            rr * stride + cc
                        };
                        let a = left[r * stride + c];
                        let b = right[rhs];
                        if a != b {
                            different += 1;
                            union += 1;
                            // Even if every cell contributes to the union, this
                            // orientation can no longer fall below the threshold.
                            if different >= enough_differences
                                && different as f64 / area as f64 >= MIN_DISTANCE
                            {
                                continue 'orientation;
                            }
                        } else if a == CLUE {
                            union += 1;
                        }
                    }
                }
                if (different as f64) / (union.max(1) as f64) < MIN_DISTANCE {
                    return true;
                }
            }
        }
    }
    false
}
fn single_supported_photo(request: &Request) -> bool {
    match &request.pictures {
        Pictures::Auto { count } => *count == 1,
        Pictures::Manual { items } => {
            matches!(items.as_slice(), [size] if matches!((size.width, size.height), (4, 4) | (4, 5) | (5, 4)))
        }
        Pictures::Fixed { items } => {
            matches!(items.as_slice(), [photo] if matches!((photo.width, photo.height), (4, 4) | (4, 5) | (5, 4)))
        }
    }
}

fn single_photo_seed_family(request: &Request, optimal_geometry: bool) -> Option<&'static str> {
    if !single_supported_photo(request) {
        return None;
    }
    if request.cutout_preset_id != "none" {
        if !optimal_geometry || !supports_small_edge_cutout(request.rows, request.cols) {
            return None;
        }
        // On these dimensions the legacy preset's orientation preserves
        // its cutout area and edge contact. Classify without advancing RNG.
        let (mask, _) = geometry::cutout(request, &mut Rng(1));
        let cutout = mask
            .iter()
            .enumerate()
            .filter_map(|(i, &cell)| cell.then_some(i));
        return small_edge_cutout_area(request.rows, request.cols, cutout).map(|_| "photo-ranked");
    }
    match (request.cols, request.rows) {
        (16, 22) => Some("separated-pairs"),
        (16, 16) | (12, 22) => Some("photo-ranked"),
        _ => None,
    }
}

fn mask_family(input: &Input, attempt: usize) -> &str {
    const FAMILIES: [&str; 3] = ["periodic", "banded", "woven"];
    if let Some(family) = &input.mask_family {
        return family;
    }
    if input.attempt_budget >= 6 {
        // Start the 21×19 fixed-corner layout with ranked masks. The last
        // three attempts still cover every family in the ordinary rotation.
        let preferred =
            if input.optimal_geometry && supports_small_fixed_corner_seed(&input.request) {
                Some(("ranked-stencil", 3))
            } else if input.optimal_geometry && supports_open_layout_seed(&input.request) {
                Some(("ranked-stencil", 2))
            } else if prefer_easier_fill(&input.request) {
                Some(("separated-pairs", 2))
            } else {
                single_photo_seed_family(&input.request, input.optimal_geometry)
                    .map(|family| (family, 2))
            };
        if let Some((preferred, preferred_attempts)) = preferred {
            return if attempt < preferred_attempts {
                preferred
            } else {
                FAMILIES[(attempt - preferred_attempts) % FAMILIES.len()]
            };
        }
    }
    FAMILIES[attempt % FAMILIES.len()]
}

fn ranked_seed_penalty(built: &geometry::Built, input: &Input) -> f64 {
    let mask = &built.mask;
    let collar = geometry::photo_margin(mask, &built.pictures);
    let (topology_cost, _) = repair::inspect(mask, &collar, &input.arrows);
    let runs = topology::scan(mask);
    let (horizontal, vertical, _) = topology::memberships(mask, &runs);
    let crossings = horizontal
        .iter()
        .zip(&vertical)
        .filter(|(h, v)| **h != NONE && **v != NONE)
        .count() as f64;
    let letters = mask.cells.iter().filter(|&&cell| cell == LETTER).count() as f64;
    let photo_area: usize = built
        .pictures
        .iter()
        .map(|picture| picture.width * picture.height)
        .sum();
    let clue_cells = mask.cells.iter().filter(|&&cell| cell == CLUE).count();
    let resources = clue_cells - photo_area + built.pictures.len();
    let gap = runs.len().abs_diff(resources);
    let mut distribution = [0; ANSWER_LENGTH_BUCKETS];
    for run in &runs {
        distribution[run.length.min(MAX_ANSWER_LENGTH)] += 1;
    }
    let count = runs.len().max(1) as f64;
    let weights = input.weights.as_ref();
    let length_cost = weights.map_or(0.0, |weights| {
        (2..=MAX_ANSWER_LENGTH)
            .map(|len| (distribution[len] as f64 - count * weight(Some(weights), len)).abs())
            .sum::<f64>()
    });
    let crossing_cost =
        (crossings - 0.65 * letters).max(0.0) + (0.63 * letters - crossings).max(0.0);
    let four_target = weights.map_or(0.125, |weights| weight(Some(weights), 4));
    topology_cost
        + 7.0 * gap as f64
        + length_cost
        + crossing_cost
        + 3.0 * distribution[2] as f64
        + (distribution[4] as f64 - four_target * count).max(0.0)
}

// Rank cheap masks before repair. This keeps profile terms out of the
// feasibility search and lets the remaining attempts use the normal rotation.
fn build_seed(
    input: &Input,
    rng: &mut Rng,
    family: &str,
    diagnostics: &mut Diagnostics,
    control: &Control,
) -> Option<geometry::Built> {
    let build = |rng: &mut Rng| {
        geometry::build(&input.request, rng, input.weights.as_ref(), family, control)
    };
    if !matches!(family, "photo-ranked" | "ranked-stencil") {
        return build(rng);
    }
    let mut best = None;
    let mut best_cost = f64::INFINITY;
    for _ in 0..16 {
        if control.stopped() {
            return None;
        }
        if let Some(seed) = build(rng) {
            bump(diagnostics, "rawSeedsRanked", 1);
            let cost = ranked_seed_penalty(&seed, input);
            if cost < best_cost {
                best_cost = cost;
                best = Some(seed);
            }
        }
    }
    best
}

pub fn generate(input: &Input, control: &Control) -> Output {
    let mut rng = Rng(input.rng_position);
    let mut d = Diagnostics::new();
    let mut best: Option<Candidate> = None;
    let mut collected = 0;
    for attempt in 0..input.attempt_budget {
        if control.stopped() {
            break;
        }
        let family = mask_family(input, attempt);
        bump(&mut d, &format!("familyAttempts_{family}"), 1);
        let Some(built) = build_seed(input, &mut rng, family, &mut d, control) else {
            bump(&mut d, "maskRejected", 1);
            continue;
        };
        let Some((e, regional)) = balance(&built, input, &mut rng, &mut d, control) else {
            continue;
        };
        if control.stopped() {
            break;
        }
        let fp = fingerprint(&e.mask);
        if input.fingerprints.contains(&fp) {
            continue;
        }
        if input
            .diversity_fingerprints
            .iter()
            .any(|old| too_similar(&fp, old, e.mask.rows, e.mask.cols))
        {
            bump(&mut d, "similarityRejected", 1);
            continue;
        }
        if quality::supply(&e, input.dictionary_counts.as_ref(), input.weights.as_ref()) > 0 {
            bump(&mut d, "supplyRejected", 1);
            continue;
        }
        let q = quality::quality(&e, &built.pictures, input.weights.as_ref(), &input.arrows);
        if q.edge_direction_deficit > 0 {
            continue;
        }
        let candidate = Candidate {
            slot_count: e.runs.len(),
            intersections: e.intersections,
            rows: e.mask.rows,
            cols: e.mask.cols,
            mask: e
                .mask
                .cells
                .chunks(e.mask.cols)
                .map(|r| String::from_utf8(r.to_vec()).unwrap())
                .collect(),
            codes: e.codes.chunks(e.mask.cols).map(|r| r.to_vec()).collect(),
            pictures: built.pictures,
            orientation: built.orientation,
            fingerprint: fp,
            quality: q,
            regional_repair_count: regional,
            mask_family: family.into(),
        };
        if best
            .as_ref()
            .is_none_or(|b| candidate.quality.quality_score < b.quality.quality_score)
        {
            best = Some(candidate);
        }
        collected += 1;
        if collected >= input.pool_size {
            break;
        }
    }
    Output {
        candidate: best,
        rng_position: rng.0,
        diagnostics: d,
        stopped: control.stopped(),
    }
}

#[cfg(test)]
mod lazy_quality_tests {
    use super::*;
    use std::sync::atomic::AtomicBool;

    #[test]
    fn broad_boards_with_small_photo_areas_use_paired_search() {
        let mut mask = Mask {
            rows: 24,
            cols: 24,
            cells: vec![LETTER; 24 * 24],
        };
        let small = Picture {
            row: 0,
            col: 0,
            width: 3,
            height: 3,
        };
        let ordinary = Picture {
            row: 12,
            col: 12,
            width: 4,
            height: 4,
        };
        assert!(supports_distant_moves(&mask, &[]));
        assert!(!supports_distant_moves(&mask, std::slice::from_ref(&small)));
        assert!(supports_distant_moves(
            &mask,
            &[small.clone(), small.clone()]
        ));
        assert!(!supports_distant_moves(&mask, &[small.clone(), ordinary]));
        mask.rows = 15;
        mask.cells.truncate(mask.rows * mask.cols);
        assert!(!supports_distant_moves(&mask, &[small.clone(), small]));
    }

    #[test]
    fn geometry_keys_check_collisions_and_repeated_changes() {
        let mut mask = Mask {
            rows: 3,
            cols: 4,
            cells: b"##***#**##**".to_vec(),
        };
        let old = mask.clone();
        let mut index = topology::RunIndex::new(&mask);
        mask.flip(1);
        mask.flip(6);
        let hash = index.changed_hash(0, &mask, &[1, 6]);
        assert_ne!(hash, 0);
        assert_eq!(hash, index.changed_hash(0, &mask, &[6, 1, 1, 3, 6]));
        index.commit(&mask, &[1, 6]);
        assert_eq!(index.changed_hash(hash, &old, &[1, 6]), 0);
        let keys = HashSet::from([GeometryKey(0, Cow::Owned(old.cells.clone()))]);
        assert!(keys.contains(&GeometryKey(0, Cow::Borrowed(old.cells.as_slice()))));
        assert!(!keys.contains(&GeometryKey(0, Cow::Borrowed(mask.cells.as_slice()))));
    }
    #[test]
    fn fill_preference_is_scoped_to_ordinary_31_by_23_grids() {
        let mut request = Request {
            rows: 23,
            cols: 31,
            pictures: Pictures::Auto { count: 0 },
            cutout_preset_id: "none".to_owned(),
            cutout_cells: None,
        };
        assert!(prefer_easier_fill(&request));
        request.pictures = Pictures::Manual { items: vec![] };
        assert!(prefer_easier_fill(&request));
        request.pictures = Pictures::Auto { count: 1 };
        assert!(!prefer_easier_fill(&request));
        request.pictures = Pictures::Manual {
            items: vec![Size {
                width: 4,
                height: 4,
            }],
        };
        assert!(!prefer_easier_fill(&request));
        request.pictures = Pictures::Auto { count: 0 };
        request.cutout_preset_id = "center-window".to_owned();
        assert!(!prefer_easier_fill(&request));
        request.cutout_preset_id = "none".to_owned();
        request.rows = 24;
        assert!(!prefer_easier_fill(&request));
    }

    #[test]
    fn separated_pairs_reserve_two_attempts_for_ordinary_grids() {
        let mut input: Input = serde_json::from_value(serde_json::json!({
            "request": {
                "rows": 23,
                "cols": 31,
                "pictures": {"mode": "auto", "count": 0},
                "cutoutPresetId": "none"
            },
            "rngPosition": 12345,
            "arrows": [{"code": 24, "directions": [6], "offsets": [[0,-1]], "renderDirections": [6]}]
        }))
        .unwrap();
        let families = |input: &Input| {
            (0..input.attempt_budget)
                .map(|attempt| mask_family(input, attempt).to_owned())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            families(&input),
            [
                "separated-pairs",
                "separated-pairs",
                "periodic",
                "banded",
                "woven",
                "periodic"
            ]
        );
        input.mask_family = Some("woven".to_owned());
        assert_eq!(families(&input), ["woven"; 6]);
        input.mask_family = None;
        let legacy = ["periodic", "banded", "woven", "periodic", "banded", "woven"];
        input.attempt_budget = 5;
        assert_eq!(families(&input), legacy[..5]);

        input.attempt_budget = 6;
        input.request.pictures = Pictures::Auto { count: 1 };
        assert_eq!(families(&input), legacy);
        input.request.pictures = Pictures::Auto { count: 0 };
        input.request.cutout_preset_id = "center-window".to_owned();
        assert_eq!(families(&input), legacy);
        input.request.cutout_preset_id = "none".to_owned();
        input.request.rows = 31;
        input.request.cols = 23;
        assert_eq!(families(&input), legacy);
    }

    #[test]
    fn single_photo_seed_families_keep_four_original_attempts() {
        let mut input: Input = serde_json::from_value(serde_json::json!({
            "request": {
                "rows": 22,
                "cols": 16,
                "pictures": {"mode": "manual", "items": [{"width": 4, "height": 5}]},
                "cutoutPresetId": "none"
            },
            "rngPosition": 12345,
            "arrows": [{"code": 24, "directions": [6], "offsets": [[0,-1]], "renderDirections": [6]}]
        }))
        .unwrap();
        for (cols, rows, preferred) in [
            (16, 22, "separated-pairs"),
            (16, 16, "photo-ranked"),
            (12, 22, "photo-ranked"),
        ] {
            input.request.cols = cols;
            input.request.rows = rows;
            let families: Vec<_> = (0..6).map(|attempt| mask_family(&input, attempt)).collect();
            assert_eq!(
                families,
                [preferred, preferred, "periodic", "banded", "woven", "periodic"]
            );
        }
        input.request.pictures = Pictures::Auto { count: 1 };
        assert_eq!(mask_family(&input, 0), "photo-ranked");
        input.attempt_budget = 5;
        assert_eq!(mask_family(&input, 0), "periodic");
        input.attempt_budget = 6;
        input.mask_family = Some("woven".to_owned());
        assert_eq!(mask_family(&input, 0), "woven");
        input.mask_family = None;
        input.request.cutout_preset_id = "stepped-corner".to_owned();
        assert_eq!(mask_family(&input, 0), "periodic");
        input.request.cutout_preset_id = "none".to_owned();
        input.request.pictures = Pictures::Auto { count: 2 };
        assert_eq!(mask_family(&input, 0), "periodic");
        input.request.pictures = Pictures::Manual {
            items: vec![Size {
                width: 6,
                height: 6,
            }],
        };
        assert_eq!(mask_family(&input, 0), "periodic");
        input.request.pictures = Pictures::Auto { count: 1 };
        input.request.cols = 11;
        assert_eq!(mask_family(&input, 0), "periodic");
    }

    #[test]
    fn small_edge_cutout_preference_uses_the_actual_mask() {
        let mut request = Request {
            rows: 22,
            cols: 16,
            pictures: Pictures::Auto { count: 1 },
            cutout_preset_id: "corner".to_owned(),
            cutout_cells: None,
        };
        assert_eq!(single_photo_seed_family(&request, false), None);
        assert_eq!(
            single_photo_seed_family(&request, true),
            Some("photo-ranked")
        );

        request.cutout_preset_id = "center-window".to_owned();
        assert_eq!(single_photo_seed_family(&request, true), None);
        request.cutout_preset_id = "edge-bite".to_owned();
        assert_eq!(single_photo_seed_family(&request, true), None);

        request.cutout_preset_id = "source-test".to_owned();
        request.cutout_cells = Some(
            (20..22)
                .flat_map(|r| (9..16).map(move |c| [r, c]))
                .collect(),
        );
        assert_eq!(
            single_photo_seed_family(&request, true),
            Some("photo-ranked")
        );
        request.pictures = Pictures::Auto { count: 2 };
        assert_eq!(single_photo_seed_family(&request, true), None);
    }

    #[test]
    fn thin_seed_preference_is_optimal_only() {
        let mut input: Input = serde_json::from_value(serde_json::json!({
            "request": {
                "rows": 12, "cols": 32,
                "pictures": {"mode": "auto", "count": 0},
                "cutoutPresetId": "none"
            },
            "rngPosition": 12345,
            "arrows": [{"code": 24, "directions": [6], "offsets": [[0,-1]], "renderDirections": [6]}]
        }))
        .unwrap();
        assert_eq!(mask_family(&input, 0), "periodic");
        input.optimal_geometry = true;
        let families: Vec<_> = (0..6).map(|attempt| mask_family(&input, attempt)).collect();
        assert_eq!(
            families,
            [
                "ranked-stencil",
                "ranked-stencil",
                "periodic",
                "banded",
                "woven",
                "periodic"
            ]
        );
    }

    #[test]
    fn medium_open_seed_preference_preserves_mode_photos_and_orientation_scope() {
        let mut input: Input = serde_json::from_value(serde_json::json!({
            "request": {
                "rows": 19, "cols": 14,
                "pictures": {"mode": "auto", "count": 0},
                "cutoutPresetId": "none"
            },
            "rngPosition": 12345,
            "arrows": [{"code": 24, "directions": [6], "offsets": [[0,-1]], "renderDirections": [6]}]
        }))
        .unwrap();
        assert_eq!(mask_family(&input, 0), "periodic");
        input.optimal_geometry = true;
        assert_eq!(mask_family(&input, 0), "ranked-stencil");
        input.request.rows = 14;
        input.request.cols = 19;
        assert_eq!(mask_family(&input, 0), "ranked-stencil");
        input.request.pictures = Pictures::Auto { count: 1 };
        assert_eq!(mask_family(&input, 0), "periodic");
    }

    #[test]
    fn small_fixed_corner_seed_keeps_the_ordinary_fallbacks() {
        let mut input: Input = serde_json::from_value(serde_json::json!({
            "request": {
                "rows": 19, "cols": 21,
                "pictures": {"mode": "manual", "items": []},
                "cutoutPresetId": "source-21x19-bottom-corner",
                "cutoutCells": (17..19).flat_map(|r| (15..21).map(move |c| [r, c])).collect::<Vec<_>>()
            },
            "rngPosition": 12345,
            "arrows": [{"code": 24, "directions": [6], "offsets": [[0,-1]], "renderDirections": [6]}]
        }))
        .unwrap();
        assert_eq!(mask_family(&input, 0), "periodic");
        input.optimal_geometry = true;
        let families: Vec<_> = (0..6).map(|attempt| mask_family(&input, attempt)).collect();
        assert_eq!(
            families,
            [
                "ranked-stencil",
                "ranked-stencil",
                "ranked-stencil",
                "periodic",
                "banded",
                "woven"
            ]
        );
        input.attempt_budget = 5;
        assert_eq!(mask_family(&input, 0), "periodic");
        input.attempt_budget = 6;
        input.request.pictures = Pictures::Auto { count: 2 };
        assert_eq!(mask_family(&input, 0), "periodic");
        input.request.pictures = Pictures::Auto { count: 0 };
        input.request.cutout_cells = Some(
            (16..18)
                .flat_map(|r| (15..21).map(move |c| [r, c]))
                .collect(),
        );
        assert_eq!(mask_family(&input, 0), "periodic");
    }

    #[test]
    fn fill_preference_penalizes_each_kind_of_excess_independently() {
        let mut e = Evaluation {
            mask: Mask {
                rows: 23,
                cols: 31,
                cells: vec![LETTER; 23 * 31],
            },
            runs: Vec::new(),
            codes: Vec::new(),
            intersections: 406,
            distribution: [0; ANSWER_LENGTH_BUCKETS],
            valid: true,
            rendered_slots: OnceLock::new(),
        };
        e.distribution[7] = 35;
        e.distribution[6] = 100;
        assert_eq!(fill_complexity_penalty(&e), 0.0);

        e.intersections = 407;
        assert!(fill_complexity_penalty(&e) > 0.0);

        e.intersections = 406;
        e.distribution[MAX_ANSWER_LENGTH] = 1;
        assert!(fill_complexity_penalty(&e) > 0.0);
    }

    #[test]
    fn bound_rejection_keeps_cached_trials_for_wider_strict_cutoffs() {
        let fixtures: serde_json::Value =
            serde_json::from_str(include_str!("../../../scripts/fixtures/template-runs.json"))
                .unwrap();
        let input: Input = serde_json::from_value(serde_json::json!({
            "request": {
                "rows": 23, "cols": 31,
                "pictures": {"mode": "auto", "count": 0},
                "cutoutPresetId": "none"
            },
            "rngPosition": 12345,
            "arrows": fixtures["arrows"].clone(),
            "profile": true
        }))
        .unwrap();
        let control = Control::new(Arc::new(AtomicBool::new(false)), None);
        let mut checked = 0;
        for case in fixtures["cases"].as_array().unwrap() {
            if case["valid"] != true {
                continue;
            }
            let rows: Vec<String> = serde_json::from_value(case["mask"].clone()).unwrap();
            let mask = Mask {
                rows: rows.len(),
                cols: rows[0].chars().count(),
                cells: rows
                    .iter()
                    .flat_map(|row| {
                        row.chars().map(|cell| match cell {
                            '#' => CLUE,
                            '%' => CUTOUT,
                            _ => LETTER,
                        })
                    })
                    .collect(),
            };
            let e = topology::assign(&mask, &input.arrows).unwrap();
            let mut diagnostics = Diagnostics::new();
            let mut search = Search {
                base_hash: 0,
                input: &input,
                pictures: &[],
                photos: vec![false; mask.cells.len()],
                resource_or_letter_cells: mask.cells.iter().filter(|&&c| c != CUTOUT).count(),
                control: &control,
                d: &mut diagnostics,
                visited: HashSet::new(),
                cache: HashMap::new(),
                order: VecDeque::new(),
                matching_cache: Default::default(),
            };
            let trial = search.inspect(e, f64::INFINITY).unwrap();
            let feasibility = trial.state.feasibility as f64;
            // The same geometry can be retried in an uphill pass with a wider
            // cutoff. Even an exact feasibility boundary is a strict reject.
            let index = topology::RunIndex::new(&mask);
            assert!(search.evaluate(&mask, &index, &[], feasibility).is_none());
            assert!(search
                .evaluate(&mask, &index, &[], feasibility + 0.5)
                .is_some());
            let before = search.d.clone();
            assert!(trial.state.score.get().is_none());
            assert!(search.below(&trial, feasibility).is_none());
            assert!(trial.state.score.get().is_none());
            assert_eq!(*search.d, before);
            assert!(!search.d.contains_key("qualityMs"));
            search.cache.insert(
                GeometryKey(0, Cow::Owned(mask.cells.clone())),
                CachedTrial::Evaluated(trial.clone()),
            );
            let index = topology::RunIndex::new(&mask);
            let cached = search.evaluate(&mask, &index, &[], f64::INFINITY).unwrap();
            assert!(Arc::ptr_eq(&cached, &trial));
            assert!(cached.state.score.get().is_none());
            let quality = quality::with_photos(&trial.e, &[], None, &input.arrows, &search.photos);
            assert_eq!(trial.state.edge, quality.edge_direction_deficit);
            let expected = feasibility
                + 8.0
                    * (quality.quality_score + fill_complexity_penalty(&trial.e))
                    * (5.0 / (5.0 + feasibility))
                    * 3.0
                    / 3.0;
            assert_eq!(search.below(&cached, expected + 1.0), Some(expected));
            assert_eq!(cached.state.score.get().copied(), Some(expected));
            assert!(expected >= feasibility);
            assert!(search.d.contains_key("qualityMs"));
            let computed = search.d.clone();
            assert!(search.below(&cached, expected).is_none());
            assert_eq!(search.below(&cached, expected + 1.0), Some(expected));
            assert_eq!(*search.d, computed, "cached quality must not be recomputed");
            checked += 1;
        }
        assert!(checked >= 2);
    }
}
