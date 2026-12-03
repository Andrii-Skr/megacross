use crate::{geometry, matching, model::*, quality, search, topology};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const OVERLONG_LENGTH_BUCKET: usize = ANSWER_LENGTH_BUCKETS;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefineInput {
    input: Input,
    mask: Vec<String>,
    codes: Vec<Vec<u16>>,
    pictures: Vec<Picture>,
    max_flips: usize,
    max_passes: usize,
    #[serde(default)]
    pair_first: bool,
    #[serde(default = "default_crossing_weight")]
    crossing_weight: f64,
    #[serde(default = "default_crossing_ceiling")]
    crossing_ceiling: f64,
    #[serde(default = "default_two_weight")]
    two_weight: f64,
    #[serde(default)]
    three_weight: f64,
    #[serde(default = "default_four_weight")]
    four_weight: f64,
    #[serde(default)]
    medium_length_weight: f64,
    length_goal_crossing_gap: Option<f64>,
    #[serde(default)]
    prior_lengths: BTreeMap<usize, usize>,
    preferred_photo_length: Option<[usize; 2]>,
    #[serde(default)]
    order_seed: u32,
}

fn default_crossing_weight() -> f64 {
    4.0
}
fn default_crossing_ceiling() -> f64 {
    0.65
}
fn default_two_weight() -> f64 {
    6.0
}

fn default_four_weight() -> f64 {
    1.5
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Refined {
    mask: Vec<String>,
    codes: Vec<Vec<u16>>,
    metrics: Profile,
    fingerprint: String,
    quality: Quality,
    changed: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Profile {
    letters: usize,
    slots: usize,
    crossings: usize,
    score: f64,
}

struct Costs {
    weights: [f64; ANSWER_LENGTH_BUCKETS],
    capacities: [usize; ANSWER_LENGTH_BUCKETS],
    has_supply: bool,
    scarce_three: bool,
    crossing_weight: f64,
    crossing_ceiling: f64,
    two_weight: f64,
    three_weight: f64,
    four_weight: f64,
    medium_length_weight: f64,
    prior_differences: [f64; ANSWER_LENGTH_BUCKETS],
    preferred_photo_length: Option<[usize; 2]>,
    has_forecast: bool,
}

impl Costs {
    fn new(args: &RefineInput) -> Self {
        let input = &args.input;
        let mut weights = [0.0; ANSWER_LENGTH_BUCKETS];
        let mut capacities = [0; ANSWER_LENGTH_BUCKETS];
        for length in 2..=MAX_ANSWER_LENGTH {
            weights[length] = weight(input.weights.as_ref(), length);
            capacities[length] = input
                .dictionary_counts
                .as_ref()
                .and_then(|d| d.get(&length))
                .copied()
                .unwrap_or(0);
        }
        let largest_entry = capacities[2..=MAX_FORECAST_ANSWER_LENGTH]
            .iter()
            .copied()
            .max()
            .unwrap_or(0);
        let prior_slots = args.prior_lengths.values().copied().sum::<usize>() as f64;
        let prior_differences = std::array::from_fn(|len| {
            args.prior_lengths.get(&len).copied().unwrap_or(0) as f64 - prior_slots * weights[len]
        });
        Self {
            weights,
            capacities,
            has_supply: input.dictionary_counts.is_some(),
            scarce_three: input.weights.is_some() && 2 * capacities[3] < largest_entry,
            crossing_weight: args.crossing_weight,
            crossing_ceiling: args.crossing_ceiling,
            two_weight: args.two_weight,
            three_weight: args.three_weight,
            four_weight: args.four_weight,
            medium_length_weight: args.medium_length_weight,
            prior_differences,
            preferred_photo_length: args.preferred_photo_length,
            has_forecast: weights.iter().any(|&weight| weight > 0.0),
        }
    }

    fn profile(&self, lengths: [i16; ANSWER_LENGTH_BUCKETS], letters: usize) -> Profile {
        let slots = lengths.iter().copied().sum::<i16>() as usize;
        let crossings = lengths
            .iter()
            .enumerate()
            .map(|(len, &n)| len * n as usize)
            .sum::<usize>()
            .saturating_sub(letters);
        let density = crossings as f64 / letters.max(1) as f64;
        let difference = |n: usize| {
            self.prior_differences[n] + lengths[n] as f64 - slots as f64 * self.weights[n]
        };
        let length_gap: f64 = (2..=MAX_ANSWER_LENGTH)
            .map(|n| difference(n).abs() - self.prior_differences[n].abs())
            .sum();
        let new_excess = |n: usize| difference(n).max(0.0) - self.prior_differences[n].max(0.0);
        let medium_penalty = if self.medium_length_weight > 0.0 {
            let deficit: f64 = (6..=8)
                .map(|n| (-difference(n)).max(0.0) - (-self.prior_differences[n]).max(0.0))
                .sum();
            self.medium_length_weight * deficit
        } else {
            0.0
        };
        let crossing_gap = (density - self.crossing_ceiling).max(0.0) + (0.63 - density).max(0.0);
        let score = self.crossing_weight * crossing_gap
            + ((if self.has_forecast { 0.5 } else { 0.0 }) * length_gap
                + self.two_weight * new_excess(2)
                + self.three_weight * new_excess(3)
                + self.four_weight * new_excess(4)
                + medium_penalty)
                / slots.max(1) as f64;
        Profile {
            letters,
            slots,
            crossings,
            score,
        }
    }

    fn available(&self, lengths: &[i16; ANSWER_LENGTH_BUCKETS], slots: usize) -> bool {
        if !self.has_supply {
            return true;
        }
        let short_limit = if self.scarce_three {
            (slots as f64 * 0.06f64.max(self.weights[3] * 2.0 + 0.03)).ceil() as usize + 1
        } else {
            usize::MAX
        };
        (2..=MAX_ANSWER_LENGTH).all(|n| {
            let limit = if n == 3 {
                self.capacities[n].min(short_limit)
            } else {
                self.capacities[n]
            };
            lengths[n] as usize <= limit
        })
    }
}

fn update_lengths_at_flip(
    lengths: &mut [i16; ANSWER_LENGTH_BUCKETS + 1],
    bits: u64,
    position: u32,
) {
    // Shift the selected bit out so only its consecutive neighbors are counted.
    // Splitting the shift on the left also covers position zero.
    let left = ((bits << (63 - position)) << 1).leading_ones() as usize;
    let right = (bits >> (position + 1)).trailing_ones() as usize;
    let joined = left + 1 + right;
    let join_delta = if bits & (1 << position) == 0 { 1 } else { -1 };
    if joined >= 2 {
        lengths[joined.min(OVERLONG_LENGTH_BUCKET)] += join_delta;
    }
    for segment in [left, right] {
        if segment >= 2 {
            lengths[segment.min(OVERLONG_LENGTH_BUCKET)] -= join_delta;
        }
    }
}

struct Layout {
    row_masks: Vec<u64>,
    col_masks: Vec<u64>,
    lengths: [i16; ANSWER_LENGTH_BUCKETS + 1],
}

impl Layout {
    fn new(mask: &Mask, e: &Evaluation) -> Self {
        let mut row_masks = vec![0; mask.rows];
        let mut col_masks = vec![0; mask.cols];
        for (i, &cell) in mask.cells.iter().enumerate() {
            if cell == LETTER {
                row_masks[i / mask.cols] |= 1 << (i % mask.cols);
                col_masks[i % mask.cols] |= 1 << (i / mask.cols);
            }
        }
        let mut lengths = [0; ANSWER_LENGTH_BUCKETS + 1];
        for (target, &source) in lengths.iter_mut().zip(e.distribution.iter()) {
            *target = source as i16;
        }
        Self {
            row_masks,
            col_masks,
            lengths,
        }
    }

    fn after(&self, cols: usize, changed: &[usize]) -> Option<[i16; ANSWER_LENGTH_BUCKETS]> {
        let mut rows = [(usize::MAX, 0u64); 4];
        let mut columns = rows;
        fn toggle(lines: &mut [(usize, u64)], line: usize, bit: usize) {
            let entry = lines
                .iter_mut()
                .find(|e| e.0 == line || e.0 == usize::MAX)
                .unwrap();
            entry.0 = line;
            entry.1 ^= 1 << bit;
        }
        for &index in changed {
            toggle(&mut rows, index / cols, index % cols);
            toggle(&mut columns, index % cols, index / cols);
        }
        let mut lengths = self.lengths;
        for (lines, baseline) in [(&rows, &self.row_masks), (&columns, &self.col_masks)] {
            for &(line, mut xor) in lines.iter().take_while(|entry| entry.0 != usize::MAX) {
                let mut bits = baseline[line];
                while xor != 0 {
                    let position = xor.trailing_zeros();
                    update_lengths_at_flip(&mut lengths, bits, position);
                    bits ^= 1 << position;
                    xor &= xor - 1;
                }
            }
        }
        (lengths[2] <= 1 && lengths[OVERLONG_LENGTH_BUCKET] == 0)
            .then(|| lengths[..ANSWER_LENGTH_BUCKETS].try_into().unwrap())
    }
}

fn match_with_preferred_photo(
    e: &Evaluation,
    pictures: &[Picture],
    arrows: &ArrowTable,
    control: &Control,
    [min, max]: [usize; 2],
) -> Option<Evaluation> {
    if pictures.is_empty() {
        return None;
    }
    let mut lengths = vec![[0, 0]; e.mask.cells.len()];
    for run in &e.runs {
        lengths[run.start][usize::from(run.down)] = run.cells.len();
    }
    matching::assign_unique_filtered(e, pictures, arrows, control, |start, option| {
        let Some(arrow) = arrows.get_code(option.code) else {
            return false;
        };
        arrow
            .directions
            .iter()
            .zip(option.resources.iter())
            .all(|(&direction, &resource)| {
                resource >= pictures.len()
                    || (min..=max).contains(&lengths[start][usize::from(direction == 8)])
            })
    })
}

fn photo_length_penalty(
    e: &Evaluation,
    photos: &[bool],
    arrows: &ArrowTable,
    [min, max]: [usize; 2],
) -> f64 {
    let mut deviation = 0;
    for run in &e.runs {
        let Some(arrow) = arrows.get_code(e.codes[run.start]) else {
            continue;
        };
        let direction = if run.down { 8 } else { 6 };
        if arrow
            .directions
            .iter()
            .zip(&arrow.offsets)
            .any(|(&dir, &[dr, dc])| {
                dir == direction && e.mask.offset(run.start, dr, dc).is_some_and(|i| photos[i])
            })
        {
            let length = run.cells.len();
            deviation += min.saturating_sub(length) + length.saturating_sub(max);
        }
    }
    0.12 * deviation as f64
}

struct Neighborhood<'a> {
    input: &'a Input,
    pictures: &'a [Picture],
    photos: &'a [bool],
    costs: &'a Costs,
    index: topology::RunIndex,
    layout: Layout,
    total_resources_or_letters: usize,
    mask: Mask,
    letters: usize,
    best_score: f64,
    best: Option<(Evaluation, Profile)>,
    length_goal: Option<&'a LengthGoal>,
    control: &'a Control,
}

struct LengthGoal {
    initial_lengths: [i16; ANSWER_LENGTH_BUCKETS],
    max_crossing_gap: f64,
}

impl LengthGoal {
    fn permits(&self, lengths: &[i16; ANSWER_LENGTH_BUCKETS], profile: &Profile) -> bool {
        let share = profile.crossings as f64 / profile.letters.max(1) as f64;
        let gap = (0.63 - share).max(0.0) + (share - 0.65).max(0.0);
        gap <= self.max_crossing_gap
            && (2..=4).all(|n| lengths[n] <= self.initial_lengths[n])
            && lengths[6..=8].iter().sum::<i16>() >= self.initial_lengths[6..=8].iter().sum()
    }

    fn reached(&self, lengths: &[usize; ANSWER_LENGTH_BUCKETS]) -> bool {
        lengths[3] + lengths[4] < (self.initial_lengths[3] + self.initial_lengths[4]) as usize
            && lengths[6..=8].iter().sum::<usize>()
                > self.initial_lengths[6..=8]
                    .iter()
                    .map(|n| *n as usize)
                    .sum()
    }
}

impl Neighborhood<'_> {
    fn try_move(&mut self, changes: &[usize]) {
        let Some(lengths) = self.layout.after(self.mask.cols, changes) else {
            return;
        };
        let add_letters = changes
            .iter()
            .filter(|&&cell| self.mask.cells[cell] == CLUE)
            .count();
        let letters = self.letters + 2 * add_letters - changes.len();
        let slots = lengths.iter().copied().sum::<i16>() as usize;
        // Converting an editable clue to a letter removes one available
        // resource. Fixed cutouts and one-resource photos do not change.
        if slots + letters != self.total_resources_or_letters
            || !self.costs.available(&lengths, slots)
        {
            return;
        }
        let mut profile = self.costs.profile(lengths, letters);
        if profile.score + 1e-10 >= self.best_score {
            return;
        }
        if self
            .length_goal
            .is_some_and(|goal| !goal.permits(&lengths, &profile))
        {
            return;
        }
        for &index in changes {
            self.mask.flip(index);
        }
        let result = (|| {
            let arrows = &self.input.arrows;
            let trial =
                topology::evaluate(&self.mask, self.index.runs(&self.mask, changes), arrows)?;
            debug_assert_eq!(trial.intersections, profile.crossings);
            if quality::edges(&trial, self.photos, trial.slots(arrows)).deficit > 0 {
                return None;
            }
            let preferred = self.costs.preferred_photo_length.and_then(|range| {
                match_with_preferred_photo(&trial, self.pictures, arrows, self.control, range)
            });
            let matched = preferred
                .or_else(|| matching::assign_unique(&trial, self.pictures, arrows, self.control))?;
            if !geometry::same_pictures(&matched.mask, self.pictures) {
                return None;
            }
            let verified = topology::verify(&matched, arrows)?;
            if !self.input.diversity_fingerprints.is_empty() || !self.input.fingerprints.is_empty()
            {
                let fp = search::fingerprint(&verified.mask);
                if self.input.fingerprints.contains(&fp)
                    || self.input.diversity_fingerprints.iter().any(|old| {
                        search::too_similar(&fp, old, verified.mask.rows, verified.mask.cols)
                    })
                {
                    return None;
                }
            }
            Some(verified)
        })();
        for &index in changes {
            self.mask.flip(index);
        }
        if let Some(e) = result {
            if let Some(range) = self.costs.preferred_photo_length {
                profile.score += photo_length_penalty(&e, self.photos, &self.input.arrows, range);
            }
            if profile.score + 1e-10 >= self.best_score {
                return;
            }
            self.best_score = profile.score;
            self.best = Some((e, profile));
        }
    }

    fn scan(&mut self, editable: &[usize], min_flips: usize, max_flips: usize) {
        for (at, &first) in editable.iter().enumerate() {
            if self.control.stopped() {
                break;
            }
            if min_flips == 1 {
                self.try_move(&[first]);
            }
            if min_flips <= 2 && max_flips >= 2 {
                for &second in &editable[at + 1..] {
                    self.try_move(&[first, second]);
                }
            }
            if max_flips < 3 {
                continue;
            }
            let cols = self.mask.cols;
            let distance =
                |a: usize, b: usize| (a / cols).abs_diff(b / cols) + (a % cols).abs_diff(b % cols);
            let local: Vec<_> = editable[at + 1..]
                .iter()
                .copied()
                .filter(|&other| distance(first, other) <= 4)
                .collect();
            for (j, &second) in local.iter().enumerate() {
                for (k, &third) in local.iter().enumerate().skip(j + 1) {
                    self.try_move(&[first, second, third]);
                    if max_flips == 4 && distance(second, third) <= 4 {
                        for &fourth in &local[k + 1..] {
                            self.try_move(&[first, second, third, fourth]);
                        }
                    }
                }
            }
        }
    }
}

pub fn refine(args: RefineInput, control: &Control) -> Result<Refined, String> {
    args.input.validate()?;
    let rows = args.input.request.rows;
    let cols = args.input.request.cols;
    if args.mask.len() != rows
        || args.mask.iter().any(|row| {
            row.len() != cols || !row.bytes().all(|c| [LETTER, CLUE, CUTOUT].contains(&c))
        })
        || args.codes.len() != rows
        || args.codes.iter().any(|row| row.len() != cols)
        || args.pictures.iter().any(|p| {
            p.row >= rows || p.col >= cols || p.height > rows - p.row || p.width > cols - p.col
        })
        || !(1..=4).contains(&args.max_flips)
        || args.max_passes > 64
        || !args.crossing_weight.is_finite()
        || !(0.0..=64.0).contains(&args.crossing_weight)
        || !(0.63..=0.65).contains(&args.crossing_ceiling)
        || !(0.0..=32.0).contains(&args.two_weight)
        || !(0.0..=32.0).contains(&args.three_weight)
        || !(0.0..=32.0).contains(&args.four_weight)
        || !(0.0..=32.0).contains(&args.medium_length_weight)
        || args
            .length_goal_crossing_gap
            .is_some_and(|gap| !(0.0..=1.0).contains(&gap))
        || args
            .preferred_photo_length
            .is_some_and(|[min, max]| min < 2 || max > MAX_ANSWER_LENGTH || min > max)
    {
        return Err("invalid refine input".into());
    }
    let costs = Costs::new(&args);
    let mask = Mask {
        rows,
        cols,
        cells: args.mask.into_iter().flat_map(String::into_bytes).collect(),
    };
    let arrows = &args.input.arrows;
    let mut e = topology::assign(&mask, arrows).ok_or("input topology cannot be evaluated")?;
    e.codes = args.codes.into_iter().flatten().collect();
    let mut e = topology::verify(&e, arrows).ok_or("input topology is invalid")?;
    if matching::assign_unique(&e, &args.pictures, arrows, control).is_none() {
        return Err("input resource assignment is invalid".into());
    }
    let letters = mask.cells.iter().filter(|&&cell| cell == LETTER).count();
    let total_resources_or_letters = e.runs.len() + letters;
    let initial_lengths = e.distribution.map(|n| n as i16);
    let length_goal = args
        .length_goal_crossing_gap
        .map(|max_crossing_gap| LengthGoal {
            initial_lengths,
            max_crossing_gap,
        });
    let mut profile = costs.profile(initial_lengths, letters);
    let photos = geometry::photo_cells(&mask, &args.pictures);
    if let Some(range) = costs.preferred_photo_length {
        profile.score += photo_length_penalty(&e, &photos, arrows, range);
    }
    let collar = geometry::photo_margin(&mask, &args.pictures);
    let mut editable: Vec<_> = (0..mask.cells.len())
        .filter(|&i| mask.cells[i] != CUTOUT && !collar[i])
        .collect();
    if args.order_seed != 0 {
        let mut rng = Rng(args.order_seed);
        for at in 0..editable.len() {
            let next = at + rng.int(editable.len() - at);
            editable.swap(at, next);
        }
    }
    let mut changed = false;
    for _ in 0..args.max_passes {
        if control.stopped() {
            break;
        }
        let mut region = Neighborhood {
            input: &args.input,
            pictures: &args.pictures,
            photos: &photos,
            costs: &costs,
            index: topology::RunIndex::new(&e.mask),
            layout: Layout::new(&e.mask, &e),
            total_resources_or_letters,
            mask: e.mask.clone(),
            letters: profile.letters,
            best_score: profile.score,
            best: None,
            length_goal: length_goal.as_ref(),
            control,
        };
        if args.pair_first && args.max_flips > 2 {
            region.scan(&editable, 1, 2);
            if region.best.is_none() && !control.stopped() {
                region.scan(&editable, 3, args.max_flips);
            }
        } else {
            region.scan(&editable, 1, args.max_flips);
        }
        let Some((next, next_profile)) = region.best else {
            break;
        };
        e = next;
        profile = next_profile;
        changed = true;
        if length_goal
            .as_ref()
            .is_some_and(|goal| goal.reached(&e.distribution))
        {
            break;
        }
    }
    let quality = quality::quality(&e, &args.pictures, args.input.weights.as_ref(), arrows);
    let fingerprint = search::fingerprint(&e.mask);
    Ok(Refined {
        mask: e
            .mask
            .cells
            .chunks(cols)
            .map(|row| String::from_utf8(row.to_vec()).unwrap())
            .collect(),
        codes: e.codes.chunks(cols).map(|row| row.to_vec()).collect(),
        metrics: profile,
        fingerprint,
        quality,
        changed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{atomic::AtomicBool, Arc};

    #[test]
    fn refinement_rejects_incomplete_clue_ownership() {
        let fixtures: serde_json::Value =
            serde_json::from_str(include_str!("../../../scripts/fixtures/template-runs.json"))
                .unwrap();
        let case = fixtures["cases"]
            .as_array()
            .unwrap()
            .iter()
            .find(|case| case["name"] == "complete-double-start")
            .unwrap();
        let mask: Vec<String> = case["mask"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| {
                row.as_str()
                    .unwrap()
                    .chars()
                    .map(|cell| if cell == '#' { '#' } else { '*' })
                    .collect()
            })
            .collect();
        let input: RefineInput = serde_json::from_value(serde_json::json!({
            "input": {
                "request": {
                    "rows": mask.len(),
                    "cols": mask[0].len(),
                    "pictures": {"mode": "auto", "count": 0},
                    "cutoutPresetId": "none"
                },
                "rngPosition": 123,
                "arrows": fixtures["arrows"]
            },
            "mask": mask,
            "codes": case["codes"],
            "pictures": [],
            "maxFlips": 4,
            "maxPasses": 1
        }))
        .unwrap();

        let control = Control::new(Arc::new(AtomicBool::new(false)), None);
        assert_eq!(
            refine(input, &control).err().as_deref(),
            Some("input resource assignment is invalid")
        );
    }

    fn lengths(mask: &Mask) -> [i16; ANSWER_LENGTH_BUCKETS + 1] {
        let mut lengths = [0; ANSWER_LENGTH_BUCKETS + 1];
        for run in topology::scan(mask) {
            lengths[run.cells.len().min(OVERLONG_LENGTH_BUCKET)] += 1;
        }
        lengths
    }

    #[test]
    fn local_length_deltas_agree_with_independent_full_scan() {
        let mask = Mask {
            rows: 8,
            cols: 7,
            cells: [
                "#######", "#******", "#******", "#******", "#######", "#******", "#******",
                "#******",
            ]
            .concat()
            .into_bytes(),
        };
        let evaluation = Evaluation {
            mask: mask.clone(),
            runs: topology::scan(&mask),
            codes: vec![0; 56],
            intersections: 0,
            distribution: lengths(&mask)[..ANSWER_LENGTH_BUCKETS]
                .iter()
                .map(|&n| n as usize)
                .collect::<Vec<_>>()
                .try_into()
                .unwrap(),
            valid: false,
            rendered_slots: Default::default(),
        };
        let layout = Layout::new(&mask, &evaluation);
        let mut rng = Rng(0x9e3779b9);
        for count in 1..=4 {
            for _ in 0..128 {
                let mut cells = Vec::new();
                while cells.len() < count {
                    let next = rng.int(mask.cells.len());
                    if !cells.contains(&next) {
                        cells.push(next);
                    }
                }
                let mut changed = mask.clone();
                for &cell in &cells {
                    changed.flip(cell);
                }
                let scanned = lengths(&changed);
                let expected = (scanned[2] <= 1 && scanned[OVERLONG_LENGTH_BUCKET] == 0)
                    .then(|| scanned[..ANSWER_LENGTH_BUCKETS].try_into().unwrap());
                assert_eq!(layout.after(mask.cols, &cells), expected);
            }
        }
    }

    #[test]
    fn local_length_deltas_keep_maximum_separate_from_overlong_runs() {
        let mask = Mask {
            rows: 1,
            cols: MAX_ANSWER_LENGTH + 1,
            cells: [vec![LETTER; MAX_ANSWER_LENGTH - 1], vec![CLUE; 2]].concat(),
        };
        let mut distribution = [0; ANSWER_LENGTH_BUCKETS];
        distribution[MAX_ANSWER_LENGTH - 1] = 1;
        let evaluation = Evaluation {
            mask: mask.clone(),
            runs: topology::scan(&mask),
            codes: vec![0; mask.cells.len()],
            intersections: 0,
            distribution,
            valid: false,
            rendered_slots: Default::default(),
        };
        let layout = Layout::new(&mask, &evaluation);
        let at_limit = layout.after(mask.cols, &[MAX_ANSWER_LENGTH - 1]).unwrap();
        assert_eq!(at_limit[MAX_ANSWER_LENGTH], 1);
        assert_eq!(at_limit.iter().sum::<i16>(), 1);
        assert_eq!(
            layout.after(mask.cols, &[MAX_ANSWER_LENGTH - 1, MAX_ANSWER_LENGTH]),
            None
        );
    }
}
