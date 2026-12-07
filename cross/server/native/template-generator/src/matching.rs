use crate::model::*;
#[cfg(test)]
use crate::topology::matching_arrows;
use std::collections::{HashMap, VecDeque};
use std::ops::Deref;

/// Arrow validation guarantees at most two resource offsets. Store these inline
/// rather than allocating a vector for every option of every inspected mask.
#[derive(Clone, Copy)]
pub struct ResourceIds {
    ids: [usize; 2],
    len: usize,
}
impl Deref for ResourceIds {
    type Target = [usize];
    fn deref(&self) -> &Self::Target {
        &self.ids[..self.len]
    }
}
impl<'a> IntoIterator for &'a ResourceIds {
    type Item = &'a usize;
    type IntoIter = std::slice::Iter<'a, usize>;
    fn into_iter(self) -> Self::IntoIter {
        self.iter()
    }
}
impl FromIterator<usize> for ResourceIds {
    fn from_iter<T: IntoIterator<Item = usize>>(iter: T) -> Self {
        let mut result = Self {
            ids: [0; 2],
            len: 0,
        };
        for id in iter {
            result.ids[result.len] = id;
            result.len += 1;
        }
        result
    }
}
#[cfg(test)]
impl From<Vec<usize>> for ResourceIds {
    fn from(ids: Vec<usize>) -> Self {
        ids.into_iter().collect()
    }
}
/// Arrow lookup only uses the set of directions, while matching uses their
/// original multiplicity. Retaining both avoids a heap vector without assuming
/// a maximum render-direction count in the incoming arrow table.
#[derive(Clone, Copy, Default)]
pub struct Directions {
    bits: u8,
    pub len: usize,
}
impl Directions {
    fn push(&mut self, dir: u8) {
        self.bits |= match dir {
            2 => 1,
            6 => 2,
            8 => 4,
            _ => 0,
        };
        self.len += 1;
    }
    #[cfg(test)]
    fn as_slice(&self) -> &[u8] {
        match self.bits {
            1 => &[2],
            2 => &[6],
            3 => &[2, 6],
            4 => &[8],
            5 => &[2, 8],
            6 => &[6, 8],
            7 => &[2, 6, 8],
            _ => &[],
        }
    }
}
#[cfg(test)]
impl From<Vec<u8>> for Directions {
    fn from(dirs: Vec<u8>) -> Self {
        let mut result = Self::default();
        for dir in dirs {
            result.push(dir);
        }
        result
    }
}
#[derive(Clone)]
pub struct OptionClue {
    pub code: u16,
    pub resources: ResourceIds,
}
#[derive(Clone)]
pub struct Group {
    pub start: usize,
    pub dirs: Directions,
    pub options: Vec<OptionClue>,
}
pub struct Problem {
    pub groups: Vec<Group>,
    pub resources: Vec<Option<usize>>,
}
#[derive(Default)]
struct ProblemScratch {
    by_cell: Vec<usize>,

    resources: Vec<Option<usize>>,
    groups: Vec<Group>,
}
struct ProblemView<'a> {
    groups: &'a [Group],
    resources: &'a [Option<usize>],
}
pub fn problem(e: &Evaluation, pictures: &[Picture], arrows: &ArrowTable) -> Problem {
    let mut scratch = ProblemScratch::default();
    let active_groups = problem_into(e, pictures, arrows, &mut scratch).groups.len();
    scratch.groups.truncate(active_groups);
    Problem {
        groups: scratch.groups,
        resources: scratch.resources,
    }
}
fn problem_into<'a>(
    e: &Evaluation,
    pictures: &[Picture],
    arrows: &ArrowTable,
    scratch: &'a mut ProblemScratch,
) -> ProblemView<'a> {
    let mask = &e.mask;
    scratch.by_cell.resize(mask.cells.len(), NONE);

    scratch.resources.clear();
    scratch.resources.resize(pictures.len(), None);
    // Each current clue cell is assigned below. The neighborhood lookup only
    // emits offsets that lead to a clue, so stale IDs on other cells are unused.
    let by_cell = &mut scratch.by_cell;
    let resources = &mut scratch.resources;
    let mut photo_rows = [0u64; 40];
    for (id, p) in pictures.iter().enumerate() {
        let span = ((1u64 << p.width) - 1) << p.col;
        for r in p.row..p.row + p.height {
            photo_rows[r] |= span;
            for c in p.col..p.col + p.width {
                by_cell[r * mask.cols + c] = id;
            }
        }
    }
    let clues = ClueRows::new(mask);
    for (r, &photos) in photo_rows.iter().take(mask.rows).enumerate() {
        let bits = clues.row(r);
        let mut ordinary = bits & !photos;
        while ordinary != 0 {
            let c = ordinary.trailing_zeros() as usize;
            let i = r * mask.cols + c;
            by_cell[i] = resources.len();
            resources.push(Some(i));
            ordinary &= ordinary - 1;
        }
    }
    let groups = &mut scratch.groups;
    let mut active_groups = 0;
    // Both rendered-slot scans visit starts in row-major order.
    for slot in e.slots(arrows) {
        let i = slot.start;
        if active_groups == 0 || groups[active_groups - 1].start != i {
            if active_groups == groups.len() {
                groups.push(Group {
                    start: i,
                    dirs: Directions::default(),
                    options: Vec::new(),
                });
            } else {
                let group = &mut groups[active_groups];
                group.start = i;
                group.dirs = Directions::default();
                group.options.clear();
            }
            active_groups += 1;
        }
        groups[active_groups - 1]
            .dirs
            .push(if slot.down { 8 } else { 6 });
    }
    let lookup = arrows.neighbors();
    let width = mask.cols as isize;
    let deltas = [
        -width - 1,
        -width,
        -width + 1,
        -1,
        0,
        1,
        width - 1,
        width,
        width + 1,
    ];
    for group in &mut groups[..active_groups] {
        let (r, c) = (group.start / mask.cols, group.start % mask.cols);
        let clue_bits = clues.neighborhood(r, c);
        for arrow in lookup.get(group.dirs.bits, clue_bits) {
            let first = by_cell[group
                .start
                .wrapping_add_signed(deltas[arrow.first as usize])];
            let resources = if let Some(second) = arrow.second {
                let second = by_cell[group.start.wrapping_add_signed(deltas[second as usize])];
                if first == second {
                    continue;
                }
                ResourceIds {
                    ids: [first, second],
                    len: 2,
                }
            } else {
                ResourceIds {
                    ids: [first, 0],
                    len: 1,
                }
            };
            group.options.push(OptionClue {
                code: arrow.code,
                resources,
            });
        }
    }
    ProblemView {
        groups: &groups[..active_groups],
        resources,
    }
}
pub struct Match {
    pub selected: Vec<Option<usize>>,
    pub exhaustive: bool,
    pub choices: usize,
}
fn augment(
    group: usize,
    groups: &[Group],
    reserved: &[bool],
    seen: &mut [usize],
    stamp: usize,
    claimed: &mut [usize],
    selected: &mut [Option<usize>],
) -> bool {
    for (option, choice) in groups[group].options.iter().enumerate() {
        let r = choice.resources[0];
        if reserved[r] || seen[r] == stamp {
            continue;
        }
        seen[r] = stamp;
        if claimed[r] == NONE
            || augment(claimed[r], groups, reserved, seen, stamp, claimed, selected)
        {
            claimed[r] = group;
            selected[group] = Some(option);
            return true;
        }
    }
    false
}
fn relaxed_augment(
    id: usize,
    answers: &[(usize, usize)],
    groups: &[Group],
    seen: &mut [usize],
    stamp: usize,
    claimed: &mut [usize],
) -> bool {
    let (group, dir) = answers[id];
    for option in &groups[group].options {
        let r = option.resources[dir];
        if seen[r] == stamp {
            continue;
        }
        seen[r] = stamp;
        if claimed[r] == NONE || relaxed_augment(claimed[r], answers, groups, seen, stamp, claimed)
        {
            claimed[r] = id;
            return true;
        }
    }
    false
}
#[cfg(test)]
fn single_capacity(
    groups: &[Group],
    singles: &[usize],
    resource_count: usize,
) -> (usize, Vec<usize>) {
    let mut claimed = vec![NONE; resource_count];
    let mut selected = vec![None; groups.len()];
    let mut seen = vec![NONE; resource_count];
    single_capacity_from(groups, singles, &mut claimed, &mut selected, &mut seen)
}
// A matched resource is dispensable exactly when an alternating path from a
// free resource reaches it. Every other matched resource is used in every
// maximum matching of the single starts. Blocking k such resources lowers
// the maximum by at least k, even when additional resources are blocked.
// Entries already matched by the earlier greedy pass remain valid when the
// reservations are lifted. Augment only those starts that are still unmatched.
fn single_capacity_from(
    groups: &[Group],
    singles: &[usize],
    claimed: &mut [usize],
    selected: &mut [Option<usize>],
    seen: &mut [usize],
) -> (usize, Vec<usize>) {
    let resource_count = claimed.len();
    let reserved = vec![false; resource_count];
    seen.fill(NONE);
    let mut maximum = 0;
    for &g in singles {
        if selected[g].is_some() || augment(g, groups, &reserved, seen, g, claimed, selected) {
            maximum += 1;
        }
    }
    if maximum == 0 {
        return (0, Vec::new());
    }
    if maximum == resource_count {
        return (maximum, (0..resource_count).collect());
    }
    let mut heads = vec![NONE; resource_count];
    let mut edges = Vec::new();
    for &g in singles {
        let Some(o) = selected[g] else { continue };
        let matched = groups[g].options[o].resources[0];
        for option in &groups[g].options {
            let r = option.resources[0];
            if r != matched {
                let next = heads[r];
                heads[r] = edges.len();
                edges.push((matched, next));
            }
        }
    }
    let mut stack = Vec::new();
    let mut reachable = vec![false; resource_count];
    for (r, &g) in claimed.iter().enumerate() {
        if g == NONE && heads[r] != NONE {
            stack.push(r);
            reachable[r] = true;
        }
    }
    while let Some(r) = stack.pop() {
        let mut edge = heads[r];
        while edge != NONE {
            let (to, next) = edges[edge];
            if !reachable[to] {
                reachable[to] = true;
                stack.push(to);
            }
            edge = next;
        }
    }
    let essential = (0..resource_count)
        .filter(|&r| claimed[r] != NONE && !reachable[r])
        .collect();
    (maximum, essential)
}
struct Component<'a> {
    groups: &'a [Group],
    singles: Vec<usize>,
    doubles: Vec<usize>,
    reserved: Vec<bool>,
    reserved_count: usize,
    claimed: Vec<usize>,
    single_selected: Vec<Option<usize>>,
    single_capacity: Option<(usize, Vec<usize>)>,
    tail_gain: Option<Vec<usize>>,
    singles_memo_enabled: bool,
    singles_memo: HashMap<Vec<bool>, bool>,
    seen: Vec<usize>,
    chosen: Vec<Option<usize>>,
    best: Vec<Option<usize>>,
    best_count: isize,
    upper: usize,
    require_all: bool,
    max_choices: usize,
    choices: &'a mut usize,
    truncated: bool,
    control: &'a Control,
}
impl Component<'_> {
    fn singles(&mut self) -> bool {
        if self.singles_memo_enabled {
            if let Some(&success) = self.singles_memo.get(self.reserved.as_slice()) {
                // Insertions happen only after the original best update. Since
                // best_count never decreases while this memo is alive, a seen
                // mask cannot improve best again or replace its double prefix.
                return success;
            }
            let (unrestricted, essential) = self.single_capacity.get_or_insert_with(|| {
                single_capacity_from(
                    self.groups,
                    &self.singles,
                    &mut self.claimed,
                    &mut self.single_selected,
                    &mut self.seen,
                )
            });
            let lost = essential.iter().filter(|&&r| self.reserved[r]).count();
            let possible = *unrestricted - lost;
            let cannot_cover = self.require_all && possible < self.singles.len();
            let cannot_improve =
                !self.require_all && (self.reserved_count + possible) as isize <= self.best_count;
            if cannot_cover || cannot_improve {
                if self.singles_memo.len() < 64 {
                    self.singles_memo
                        .insert(self.reserved.clone(), cannot_improve);
                }
                return cannot_improve;
            }
        }
        self.claimed.fill(NONE);
        self.single_selected.fill(None);
        self.seen.fill(NONE);
        let mut count = self.reserved_count;
        for &g in &self.singles {
            if augment(
                g,
                self.groups,
                &self.reserved,
                &mut self.seen,
                g,
                &mut self.claimed,
                &mut self.single_selected,
            ) {
                count += 1;
            } else if self.require_all {
                if self.singles_memo_enabled && self.singles_memo.len() < 64 {
                    self.singles_memo.insert(self.reserved.clone(), false);
                }
                return false;
            }
        }
        if count as isize > self.best_count {
            self.best_count = count as isize;
            self.best.clone_from(&self.chosen);
            for &g in &self.singles {
                self.best[g] = self.single_selected[g];
            }
        }
        if self.singles_memo_enabled && self.singles_memo.len() < 64 {
            self.singles_memo.insert(self.reserved.clone(), true);
        }
        true
    }
    // A double start contributes at most two resources. Each essential single
    // resource it takes costs one attainable single match. The suffix sum uses
    // the best such gain for each remaining double; conflicts can only lower it.
    fn cannot_improve(&mut self, index: usize) -> bool {
        let Some((maximum, essential)) = &self.single_capacity else {
            return false;
        };
        let tail = self.tail_gain.get_or_insert_with(|| {
            let mut needed = vec![false; self.reserved.len()];
            for &r in essential {
                needed[r] = true;
            }
            let mut tail = vec![0; self.doubles.len() + 1];
            for (d, &g) in self.doubles.iter().enumerate().rev() {
                let gain = self.groups[g]
                    .options
                    .iter()
                    .map(|o| 2 - o.resources.iter().filter(|&&r| needed[r]).count())
                    .max()
                    .unwrap_or(0);
                tail[d] = tail[d + 1] + gain;
            }
            tail
        });
        let lost = essential.iter().filter(|&&r| self.reserved[r]).count();
        let possible = self.reserved_count + maximum - lost + tail[index];
        possible as isize <= self.best_count
    }
    fn search(&mut self, index: usize) {
        self.search_with_proof(index, false);
    }
    fn search_with_proof(&mut self, index: usize, no_improvement: bool) {
        let reserved = self.reserved_count;
        if self.best_count == self.upper as isize
            || (reserved + 2 * (self.doubles.len() - index) + self.singles.len()) as isize
                <= self.best_count
        {
            return;
        }
        if self.control.stopped() {
            self.truncated = true;
            return;
        }
        if index == self.doubles.len() {
            if !no_improvement {
                self.singles();
            }
            return;
        }
        if *self.choices >= self.max_choices {
            self.truncated = true;
            return;
        }
        *self.choices += 1;
        if self.require_all && reserved > 0 && !self.singles() {
            return;
        }
        // A branch cannot displace an incumbent if even its upper bound is
        // too low. Keep walking the original bounded decision nodes so later
        // components receive exactly the same number of choices.
        let no_improvement = no_improvement || !self.require_all && self.cannot_improve(index);
        if no_improvement && index + 1 == self.doubles.len() {
            return;
        }
        let group = self.doubles[index];
        for option in 0..self.groups[group].options.len() {
            let ids = &self.groups[group].options[option].resources;
            if ids.iter().any(|&r| self.reserved[r]) {
                continue;
            }
            self.chosen[group] = Some(option);
            for &r in ids {
                self.reserved[r] = true;
                self.reserved_count += 1;
            }
            self.search_with_proof(index + 1, no_improvement);
            self.chosen[group] = None;
            for &r in &self.groups[group].options[option].resources {
                self.reserved[r] = false;
                self.reserved_count -= 1;
            }
            if self.best_count == self.upper as isize {
                return;
            }
        }
        if !self.require_all {
            self.search_with_proof(index + 1, no_improvement);
        }
    }
}
#[derive(Clone)]
struct CachedComponent {
    budget: usize,
    truncated: bool,
    selected: Vec<Option<usize>>,
    choices: usize,
    exhaustive: bool,
}
#[derive(Default)]
pub struct MatchingCache {
    entries: HashMap<Vec<u16>, CachedComponent>,
    order: VecDeque<Vec<u16>>,
    key_words: usize,
    problem_scratch: ProblemScratch,
    owners_scratch: Vec<Vec<usize>>,
    owner_seen_scratch: Vec<usize>,
    component_scratch: Vec<usize>,
    resource_ids_scratch: Vec<usize>,
    key_scratch: Vec<u16>,
    pub hits: usize,
}
impl MatchingCache {
    fn insert(&mut self, key: Vec<u16>, value: CachedComponent) {
        if let Some(entry) = self.entries.get_mut(&key) {
            *entry = value;
            return;
        }
        const MAX_WORDS: usize = 262144;
        if key.len() > MAX_WORDS {
            return;
        }
        while self.entries.len() >= 2048 || self.key_words + key.len() > MAX_WORDS {
            let Some(old) = self.order.pop_front() else {
                break;
            };
            self.key_words -= old.len();
            self.entries.remove(&old);
        }
        self.key_words += key.len();
        self.order.push_back(key.clone());
        self.entries.insert(key, value);
    }
}
pub fn match_groups(
    groups: &[Group],
    resource_count: usize,
    max_choices: usize,
    require_all: bool,
    control: &Control,
) -> Match {
    match_groups_cached(
        groups,
        resource_count,
        max_choices,
        require_all,
        control,
        None,
    )
}
pub(crate) fn match_groups_cached(
    groups: &[Group],
    resource_count: usize,
    max_choices: usize,
    require_all: bool,
    control: &Control,
    cache: Option<&mut MatchingCache>,
) -> Match {
    match_groups_below(
        groups,
        resource_count,
        max_choices,
        require_all,
        control,
        cache,
        usize::MAX,
    )
    .unwrap()
}
fn match_groups_below(
    groups: &[Group],
    resource_count: usize,
    max_choices: usize,
    require_all: bool,
    control: &Control,
    mut cache: Option<&mut MatchingCache>,
    unmatched_limit: usize,
) -> Option<Match> {
    // Reuse each resource's adjacency vector across evaluations. Clearing every
    // retained row and stamp also handles changing picture/clue resource counts.
    let (mut owners, mut seen, mut component, mut resource_ids, mut key) = cache
        .as_deref_mut()
        .map(|cache| {
            (
                std::mem::take(&mut cache.owners_scratch),
                std::mem::take(&mut cache.owner_seen_scratch),
                std::mem::take(&mut cache.component_scratch),
                std::mem::take(&mut cache.resource_ids_scratch),
                std::mem::take(&mut cache.key_scratch),
            )
        })
        .unwrap_or_default();
    owners.resize_with(resource_count, Vec::new);
    for row in &mut owners {
        row.clear();
    }
    seen.resize(resource_count, NONE);
    seen.fill(NONE);
    for (g, group) in groups.iter().enumerate() {
        for option in &group.options {
            for &r in &option.resources {
                if seen[r] != g {
                    seen[r] = g;
                    owners[r].push(g);
                }
            }
        }
    }
    let mut selected = vec![None; groups.len()];
    let mut visited = vec![false; groups.len()];
    let mut choices = 0;
    let mut exhaustive = true;
    let mut unmatched = 0;
    let mut resource_marks = vec![NONE; resource_count];
    let mut resource_local = vec![NONE; resource_count];
    let mut single_claims = vec![NONE; resource_count];
    let mut single_seen = vec![NONE; resource_count];
    let none_reserved = vec![false; resource_count];
    for root in 0..groups.len() {
        if visited[root] {
            continue;
        }
        component.clear();
        component.push(root);
        visited[root] = true;
        resource_ids.clear();
        let mut at = 0;
        while at < component.len() {
            let g = component[at];
            at += 1;
            for o in &groups[g].options {
                for &r in &o.resources {
                    if resource_marks[r] == root {
                        continue;
                    }
                    resource_marks[r] = root;
                    resource_ids.push(r);
                    for &id in &owners[r] {
                        if !visited[id] {
                            visited[id] = true;
                            component.push(id);
                        }
                    }
                }
            }
        }
        // An isolated start owns every resource in its choices exclusively.
        // Greedy matching selects its first option without consuming any branch budget.
        if component.len() == 1 {
            selected[root] = ((1..=2).contains(&groups[root].dirs.len)
                && !groups[root].options.is_empty())
            .then_some(0);
            unmatched += usize::from(selected[root].is_none());
            if unmatched >= unmatched_limit {
                break;
            }
            continue;
        }
        // Single-direction starts form an ordinary bipartite graph. Running the
        // same stable augmentation once already obtains its maximum matching.
        if component.iter().all(|&g| groups[g].dirs.len == 1) {
            component.sort_by_key(|&g| groups[g].options.len());
            for &g in &component {
                if !augment(
                    g,
                    groups,
                    &none_reserved,
                    &mut single_seen,
                    g,
                    &mut single_claims,
                    &mut selected,
                ) && require_all
                {
                    // The general matcher reports no partial solution when all
                    // starts in this component are required and any one fails.
                    for &g in &component {
                        selected[g] = None;
                    }
                    break;
                }
            }
            if unmatched_limit != usize::MAX {
                unmatched += component
                    .iter()
                    .filter(|&&group| selected[group].is_none())
                    .count();
                if unmatched >= unmatched_limit {
                    break;
                }
            }
            continue;
        }
        // Solve each conflict component in its own compact index space. Most components
        // contain one or two starts; global-sized work arrays made those quadratic.
        resource_ids.sort_unstable();
        for (local, &global) in resource_ids.iter().enumerate() {
            resource_local[global] = local;
        }
        // Resource ranks and component order fully describe this subproblem.
        // An untruncated traversal can be replayed under any remaining budget
        // that covers its visited nodes. A truncated traversal needs the same budget.
        let cacheable = component.len() <= 128
            && resource_ids.len() <= 32768
            && component.iter().all(|&g| {
                groups[g].options.len() <= u16::MAX as usize
                    && groups[g].dirs.len <= u16::MAX as usize
            });
        if let Some(cache) = cache.as_deref_mut().filter(|_| cacheable) {
            key.clear();
            key.extend([
                u16::from(require_all),
                resource_ids.len() as u16,
                component.len() as u16,
            ]);
            for &g in &component {
                key.extend([groups[g].dirs.len as u16, groups[g].options.len() as u16]);
                for option in &groups[g].options {
                    let first = resource_local[option.resources[0]] as u16;
                    if option.resources.len() == 2 {
                        key.extend([first | 0x8000, resource_local[option.resources[1]] as u16]);
                    } else {
                        key.push(first);
                    }
                }
            }
            let budget = max_choices.saturating_sub(choices);
            if let Some(saved) = cache.entries.get(key.as_slice()).filter(|saved| {
                saved.budget == budget || !saved.truncated && saved.choices <= budget
            }) {
                for (&global, &choice) in component.iter().zip(&saved.selected) {
                    selected[global] = choice;
                }
                choices += saved.choices;
                exhaustive &= saved.exhaustive;
                cache.hits += 1;
                if unmatched_limit != usize::MAX {
                    unmatched += saved
                        .selected
                        .iter()
                        .filter(|choice| choice.is_none())
                        .count();
                    if unmatched >= unmatched_limit {
                        break;
                    }
                }
                continue;
            }
        }
        let choices_before = choices;
        let compact = component.len() * 2 < groups.len();
        let local_groups: Vec<_> = if compact {
            component
                .iter()
                .map(|&g| Group {
                    start: groups[g].start,
                    dirs: groups[g].dirs,
                    options: groups[g]
                        .options
                        .iter()
                        .map(|o| OptionClue {
                            code: o.code,
                            resources: o.resources.iter().map(|&r| resource_local[r]).collect(),
                        })
                        .collect(),
                })
                .collect()
        } else {
            Vec::new()
        };
        let local_ids: Vec<_> = if compact {
            (0..local_groups.len()).collect()
        } else {
            component.clone()
        };
        let groups = if compact { &local_groups } else { groups };
        let resource_count = if compact {
            resource_ids.len()
        } else {
            resource_count
        };
        let mut singles: Vec<_> = local_ids
            .iter()
            .copied()
            .filter(|&g| groups[g].dirs.len == 1)
            .collect();
        singles.sort_by_key(|&g| groups[g].options.len());
        let mut doubles: Vec<_> = local_ids
            .iter()
            .copied()
            .filter(|&g| groups[g].dirs.len == 2)
            .collect();
        doubles.sort_by_key(|&g| groups[g].options.len());
        let upper = resource_ids.len().min(singles.len() + 2 * doubles.len());
        let mut state = Component {
            groups,
            singles,
            doubles,
            reserved: vec![false; resource_count],
            reserved_count: 0,
            claimed: vec![NONE; resource_count],
            single_selected: vec![None; groups.len()],
            single_capacity: None,
            tail_gain: None,
            singles_memo_enabled: false,
            singles_memo: HashMap::new(),
            seen: vec![NONE; resource_count],
            chosen: vec![None; groups.len()],
            best: vec![None; groups.len()],
            best_count: -1,
            upper,
            require_all,
            max_choices,
            choices: &mut choices,
            truncated: false,
            control,
        };
        for &g in &state.doubles {
            if let Some((o, ids)) = groups[g]
                .options
                .iter()
                .enumerate()
                .find(|(_, o)| o.resources.iter().all(|&r| !state.reserved[r]))
            {
                state.chosen[g] = Some(o);
                for &r in &ids.resources {
                    state.reserved[r] = true;
                    state.reserved_count += 1;
                }
            }
        }
        state.singles();
        state.chosen.fill(None);
        state.reserved.fill(false);
        state.reserved_count = 0;
        if state.best_count < state.upper as isize {
            // The grouped greedy assignment is a valid matching in the relaxed
            // graph. Start from it and augment just the remaining answers.
            let mut answers = Vec::with_capacity(state.singles.len() + 2 * state.doubles.len());
            let mut free = Vec::new();
            let mut claimed = vec![NONE; resource_count];
            for &g in &local_ids {
                for dir in 0..groups[g].dirs.len {
                    let id = answers.len();
                    answers.push((g, dir));
                    if let Some(o) = state.best[g] {
                        claimed[groups[g].options[o].resources[dir]] = id;
                    } else {
                        free.push(id);
                    }
                }
            }
            let mut seen = vec![NONE; resource_count];
            let mut size = answers.len() - free.len();
            for id in free {
                if relaxed_augment(id, &answers, groups, &mut seen, id, &mut claimed) {
                    size += 1;
                }
            }
            state.upper = size;
        }
        if !require_all || state.upper == state.singles.len() + 2 * state.doubles.len() {
            // The initial greedy/single-only path allocates no memo. Enable it
            // only when a bounded branch search can repeat a reserved mask.
            state.singles_memo_enabled = state.best_count < state.upper as isize;
            state.search(0);
        }
        if state.truncated && state.best_count < state.upper as isize {
            exhaustive = false;
        }
        if !control.stopped() {
            if let Some(cache) = cache.as_deref_mut().filter(|_| cacheable) {
                cache.insert(
                    key.clone(),
                    CachedComponent {
                        budget: max_choices.saturating_sub(choices_before),
                        truncated: state.truncated,
                        selected: local_ids.iter().map(|&id| state.best[id]).collect(),
                        choices: *state.choices - choices_before,
                        exhaustive: !state.truncated || state.best_count == state.upper as isize,
                    },
                );
            }
        }
        for (&local, &global) in local_ids.iter().zip(&component) {
            selected[global] = state.best[local];
            unmatched += usize::from(selected[global].is_none());
        }
        if unmatched >= unmatched_limit {
            break;
        }
    }
    // All normal exits, including cache-hit paths, return through this point.
    // Bound the retained workspace for unusually large direct-call problems.
    if let Some(cache) = cache {
        if owners.len() <= 2048
            && owners.capacity() <= 4096
            && seen.capacity() <= 4096
            && owners.iter().map(Vec::capacity).sum::<usize>() <= 65536
        {
            cache.owners_scratch = owners;
            cache.owner_seen_scratch = seen;
        }
        if component.capacity() <= 4096 && resource_ids.capacity() <= 4096 && key.capacity() <= 4096
        {
            cache.component_scratch = component;
            cache.resource_ids_scratch = resource_ids;
            cache.key_scratch = key;
        }
    }
    (unmatched < unmatched_limit).then_some(Match {
        selected,
        exhaustive,
        choices,
    })
}
#[derive(Clone)]
pub struct Diagnostic {
    pub answers: usize,
    pub resources: usize,
    pub doubles: usize,
    pub bad: usize,
    pub unmatched: usize,
    pub focus: Vec<usize>,
    pub exhaustive: bool,
    pub choices: usize,
}
pub fn diagnose(
    e: &Evaluation,
    pictures: &[Picture],
    arrows: &ArrowTable,
    control: &Control,
    cache: Option<&mut MatchingCache>,
) -> Diagnostic {
    diagnose_below(e, pictures, arrows, control, cache, f64::INFINITY).unwrap()
}
pub(crate) fn diagnose_below(
    e: &Evaluation,
    pictures: &[Picture],
    arrows: &ArrowTable,
    control: &Control,
    mut cache: Option<&mut MatchingCache>,
    cutoff: f64,
) -> Option<Diagnostic> {
    let mut scratch = cache
        .as_deref_mut()
        .map(|cache| std::mem::take(&mut cache.problem_scratch))
        .unwrap_or_default();
    let p = problem_into(e, pictures, arrows, &mut scratch);
    let result = diagnose_problem_below(p, control, cache.as_deref_mut(), cutoff);
    // Groups beyond the active view retain only owned allocations, never an
    // Evaluation reference. Bound all retained buffers for synthetic inputs.
    if let Some(cache) = cache {
        if scratch.by_cell.capacity() <= 4096
            && scratch.resources.capacity() <= 4096
            && scratch.groups.capacity() <= 4096
            && scratch
                .groups
                .iter()
                .map(|g| g.options.capacity())
                .sum::<usize>()
                <= 65536
        {
            cache.problem_scratch = scratch;
        }
    }
    result
}
fn diagnose_problem_below(
    p: ProblemView<'_>,
    control: &Control,
    cache: Option<&mut MatchingCache>,
    cutoff: f64,
) -> Option<Diagnostic> {
    let mut possible = vec![false; p.resources.len()];
    let mut no_option = Vec::new();
    // A group whose every option uses r competes for r with every other
    // such group. Count each group in at most one bucket, even for double
    // arrows, so collisions are a lower bound on unmatched groups.
    let mut mandatory = vec![
        0u16;
        if cutoff.is_finite() {
            p.resources.len()
        } else {
            0
        }
    ];
    let mut collisions = 0;
    for group in p.groups {
        if group.options.is_empty() {
            no_option.push(group.start);
            continue;
        }
        let mut forced = 0;
        let first = &group.options[0].resources;
        if cutoff.is_finite() {
            forced = (1 << first.len()) - 1;
        }
        for o in &group.options {
            for &r in &o.resources {
                possible[r] = true;
            }
            if forced != 0 {
                for (i, r) in first.iter().enumerate() {
                    if !o.resources.contains(r) {
                        forced &= !(1 << i);
                    }
                }
            }
        }
        if forced != 0 {
            let r = if forced == 2 || forced == 3 && mandatory[first[1]] > mandatory[first[0]] {
                first[1]
            } else {
                first[0]
            };
            collisions += usize::from(mandatory[r] != 0);
            mandatory[r] += 1;
        }
    }
    let bad = no_option.len() + possible.iter().filter(|&&v| !v).count();
    let unmatched_limit = if cutoff.is_finite() {
        (cutoff.ceil() as usize).saturating_sub(5 * bad).div_ceil(3)
    } else {
        usize::MAX
    };
    if collisions + no_option.len() >= unmatched_limit {
        return None;
    }
    let matched = match_groups_below(
        p.groups,
        p.resources.len(),
        16,
        false,
        control,
        cache,
        unmatched_limit,
    )?;
    let mut used = vec![false; p.resources.len()];
    for (g, group) in p.groups.iter().enumerate() {
        if let Some(o) = matched.selected[g] {
            for &r in &group.options[o].resources {
                used[r] = true;
            }
        }
    }
    let mut focus = no_option.clone();
    for (g, group) in p.groups.iter().enumerate() {
        if matched.selected[g].is_none() {
            focus.push(group.start);
        }
    }
    for (r, cell) in p.resources.iter().enumerate() {
        if !possible[r] {
            if let Some(i) = cell {
                focus.push(*i);
            }
        }
    }
    for (r, cell) in p.resources.iter().enumerate() {
        if !used[r] {
            if let Some(i) = cell {
                focus.push(*i);
            }
        }
    }
    Some(Diagnostic {
        answers: p.groups.iter().map(|g| g.dirs.len).sum(),
        resources: p.resources.len(),
        doubles: p.groups.iter().filter(|g| g.dirs.len == 2).count(),
        bad,
        unmatched: matched.selected.iter().filter(|o| o.is_none()).count(),
        focus,
        exhaustive: matched.exhaustive,
        choices: matched.choices,
    })
}
pub fn assign_unique(
    e: &Evaluation,
    pictures: &[Picture],
    arrows: &ArrowTable,
    control: &Control,
) -> Option<Evaluation> {
    assign_unique_filtered(e, pictures, arrows, control, |_, _| true)
}

pub(crate) fn assign_unique_filtered(
    e: &Evaluation,
    pictures: &[Picture],
    arrows: &ArrowTable,
    control: &Control,
    keep_option: impl Fn(usize, &OptionClue) -> bool,
) -> Option<Evaluation> {
    let mut p = problem(e, pictures, arrows);
    for group in &mut p.groups {
        group
            .options
            .retain(|option| keep_option(group.start, option));
    }
    if p.groups.iter().map(|g| g.dirs.len).sum::<usize>() != p.resources.len()
        || p.groups.iter().any(|g| g.options.is_empty())
    {
        return None;
    }
    let matched = match_groups(&p.groups, p.resources.len(), 2048, true, control);
    if matched.selected.iter().any(Option::is_none) {
        return None;
    }
    let mut result = e.clone();
    for (g, choice) in matched.selected.iter().enumerate() {
        result.codes[p.groups[g].start] = p.groups[g].options[choice.unwrap()].code;
    }
    result.rendered_slots.take();
    // Independently recount the resources selected by the materialized codes.
    let actual = problem(&result, pictures, arrows);
    let mut counts = vec![0; actual.resources.len()];
    for g in &actual.groups {
        let o = g.options.iter().find(|o| o.code == result.codes[g.start])?;
        for &r in &o.resources {
            counts[r] += 1;
        }
    }
    if counts.iter().any(|&n| n != 1) {
        return None;
    }
    Some(result)
}

#[cfg(test)]
mod compact_representation_tests {
    use super::*;

    #[test]
    fn direction_set_retains_lookup_order_and_original_multiplicity() {
        let arrows: ArrowTable = vec![
            Arrow {
                code: 11,
                directions: vec![2, 6],
                offsets: vec![[0, -1], [-1, 0]],
                render_directions: vec![6],
            },
            Arrow {
                code: 22,
                directions: vec![6, 8],
                offsets: vec![[0, -1], [-1, 0]],
                render_directions: vec![6, 8],
            },
            Arrow {
                code: 33,
                directions: vec![8],
                offsets: vec![[-1, 0]],
                render_directions: vec![8],
            },
            Arrow {
                code: 44,
                directions: vec![8, 6],
                offsets: vec![[-1, 0], [0, -1]],
                render_directions: vec![8, 6],
            },
        ]
        .into();
        for dirs in [
            vec![],
            vec![2],
            vec![6],
            vec![8],
            vec![6, 2, 6],
            vec![8, 6, 8],
            vec![2, 8, 6, 2],
            vec![9, 8, 9],
        ] {
            let compact = Directions::from(dirs.clone());
            assert_eq!(compact.len, dirs.len());
            let expected: Vec<_> = matching_arrows(&arrows, &dirs).map(|a| a.code).collect();
            let actual: Vec<_> = matching_arrows(&arrows, compact.as_slice())
                .map(|a| a.code)
                .collect();
            assert_eq!(actual, expected);
        }
    }
}

#[cfg(test)]
mod singles_memo_tests {
    use super::*;
    use std::sync::{atomic::AtomicBool, Arc};

    fn groups() -> Vec<Group> {
        let definitions = [
            (vec![6, 8], vec![vec![0, 1], vec![1, 0], vec![2, 3]]),
            (vec![6], vec![vec![0]]),
            (vec![8], vec![vec![4]]),
            (vec![6, 8], vec![vec![1, 5], vec![5, 1], vec![2, 5]]),
        ];
        definitions
            .into_iter()
            .enumerate()
            .map(|(start, (dirs, options))| Group {
                start,
                dirs: dirs.into(),
                options: options
                    .into_iter()
                    .enumerate()
                    .map(|(code, resources)| OptionClue {
                        code: (start * 10 + code + 1) as u16,
                        resources: resources.into(),
                    })
                    .collect(),
            })
            .collect()
    }
    fn component<'a>(
        groups: &'a [Group],
        require_all: bool,
        max_choices: usize,
        choices: &'a mut usize,
        control: &'a Control,
    ) -> Component<'a> {
        Component {
            groups,
            singles: vec![1, 2],
            doubles: vec![0, 3],
            reserved: vec![false; 6],
            reserved_count: 0,
            claimed: vec![NONE; 6],
            single_selected: vec![None; groups.len()],
            single_capacity: None,
            tail_gain: None,
            singles_memo_enabled: false,
            singles_memo: HashMap::new(),
            seen: vec![NONE; 6],
            chosen: vec![None; groups.len()],
            best: vec![None; groups.len()],
            best_count: -1,
            upper: 6,
            require_all,
            max_choices,
            choices,
            truncated: false,
            control,
        }
    }
    fn assert_same_result(actual: &Component<'_>, expected: &Component<'_>) {
        // claimed/seen/single_selected are disposable workspace. The observable
        // selection is best, which cached calls must preserve exactly.
        assert_eq!(actual.best, expected.best);
        assert_eq!(actual.best_count, expected.best_count);
        assert_eq!(actual.chosen, expected.chosen);
        assert_eq!(actual.reserved, expected.reserved);
        assert_eq!(actual.reserved_count, expected.reserved_count);
        assert_eq!(*actual.choices, *expected.choices);
        assert_eq!(actual.truncated, expected.truncated);
    }
    #[test]
    fn repeated_mask_keeps_current_best_across_prefixes_and_later_improvement() {
        let groups = groups();
        let control = Control::new(Arc::new(AtomicBool::new(false)), None);
        for require_all in [false, true] {
            let mut memo_choices = 0;
            let mut plain_choices = 0;
            let mut memo = component(&groups, require_all, 2048, &mut memo_choices, &control);
            let mut plain = component(&groups, require_all, 2048, &mut plain_choices, &control);
            // Initial greedy calls keep a zero-capacity map. Enable memo only
            // afterwards, matching the production search's allocation gate.
            assert_eq!(memo.singles(), plain.singles());
            assert_eq!(memo.singles_memo.capacity(), 0);
            memo.singles_memo_enabled = true;
            for option in [0, 1, 2, 1] {
                let ids = groups[0].options[option].resources;
                for state in [&mut memo, &mut plain] {
                    state.reserved.fill(false);
                    for &r in &ids {
                        state.reserved[r] = true;
                    }
                    state.reserved_count = ids.len();
                    state.chosen.fill(None);
                    state.chosen[0] = Some(option);
                }
                let expected = plain.singles();
                let actual = memo.singles();
                assert_eq!(actual, expected);
                assert_eq!(actual, !require_all || option == 2);
                assert_same_result(&memo, &plain);
            }
            assert_eq!(memo.singles_memo.len(), 2);
            assert_eq!(memo.best_count, 4);
            assert_eq!(memo.best[0], Some(2));
        }
    }
    #[test]
    fn duplicate_pair_search_preserves_selection_and_shared_branch_budget() {
        let groups = groups();
        let control = Control::new(Arc::new(AtomicBool::new(false)), None);
        for require_all in [false, true] {
            for budget in [0, 1, 16, 2048] {
                let mut memo_choices = 0;
                let mut plain_choices = 0;
                let mut memo = component(&groups, require_all, budget, &mut memo_choices, &control);
                let mut plain =
                    component(&groups, require_all, budget, &mut plain_choices, &control);
                memo.singles_memo_enabled = true;
                memo.search(0);
                plain.search(0);
                assert_same_result(&memo, &plain);
                if budget >= 16 {
                    assert_eq!(memo.best_count, 6);
                    assert!(memo.best.iter().all(Option::is_some));
                }
            }
        }
    }
}

#[cfg(test)]
mod problem_scratch_reset_tests {
    use super::*;
    use std::sync::{atomic::AtomicBool, Arc};

    #[test]
    fn reused_problem_resets_groups_resources_and_photo_ownership() {
        let fixtures: serde_json::Value =
            serde_json::from_str(include_str!("../../../scripts/fixtures/template-runs.json"))
                .unwrap();
        let arrows: ArrowTable = serde_json::from_value(fixtures["arrows"].clone()).unwrap();
        let control = Control::new(Arc::new(AtomicBool::new(false)), None);
        let mut rng = Rng(1987654321);
        let mut cache = MatchingCache::default();
        let mut resource_counts = Vec::new();
        for (rows, cols, photo_count) in [
            (23, 31, 0),
            (5, 5, 1),
            (40, 40, 2),
            (9, 13, 0),
            (15, 11, 1),
            (5, 7, 0),
        ] {
            let mut mask = Mask {
                rows,
                cols,
                cells: (0..rows * cols)
                    .map(|_| match rng.int(10) {
                        0 => CUTOUT,
                        1..=3 => CLUE,
                        _ => LETTER,
                    })
                    .collect(),
            };
            let mut photos = Vec::new();
            if photo_count > 0 {
                photos.push(Picture {
                    row: 1,
                    col: 1,
                    width: 4,
                    height: 4,
                });
            }
            if photo_count > 1 {
                photos.push(Picture {
                    row: rows - 5,
                    col: cols - 5,
                    width: 4,
                    height: 4,
                });
            }
            for p in &photos {
                for r in p.row..p.row + p.height {
                    for c in p.col..p.col + p.width {
                        mask.cells[r * cols + c] = CLUE;
                    }
                }
            }
            let e = Evaluation {
                mask,
                runs: Vec::new(),
                codes: (0..rows * cols)
                    .map(|_| arrows[rng.int(arrows.len())].code)
                    .collect(),
                intersections: 0,
                distribution: [0; ANSWER_LENGTH_BUCKETS],
                valid: false,
                rendered_slots: Default::default(),
            };
            for _ in 0..2 {
                let actual = diagnose(&e, &photos, &arrows, &control, Some(&mut cache));
                let fresh = diagnose(&e, &photos, &arrows, &control, None);
                resource_counts.push(actual.resources);
                assert_eq!(
                    (
                        actual.answers,
                        actual.resources,
                        actual.doubles,
                        actual.bad,
                        actual.unmatched,
                        actual.focus,
                        actual.exhaustive,
                        actual.choices
                    ),
                    (
                        fresh.answers,
                        fresh.resources,
                        fresh.doubles,
                        fresh.bad,
                        fresh.unmatched,
                        fresh.focus,
                        fresh.exhaustive,
                        fresh.choices
                    )
                );
            }
        }
        assert!(resource_counts.windows(2).any(|pair| pair[0] != pair[1]));
        assert!(
            cache.hits > 0,
            "repeat calls must exercise the component cache too"
        );
    }
}

#[cfg(test)]
mod cutoff_tests {
    use super::*;
    use std::sync::{atomic::AtomicBool, Arc};

    #[test]
    fn bounded_diagnostics_match_unbounded_on_both_sides_of_each_score() {
        let control = Control::new(Arc::new(AtomicBool::new(false)), None);
        let mut rng = Rng(273784);
        let mut cache = MatchingCache::default();
        for _ in 0..180 {
            let resources = (0..2 + rng.int(12)).map(Some).collect::<Vec<_>>();
            let groups = (0..1 + rng.int(18))
                .map(|start| {
                    let pair = rng.int(4) == 0;
                    let options = (0..rng.int(5))
                        .map(|index| {
                            let first = rng.int(resources.len());
                            let mut ids = vec![first];
                            if pair {
                                ids.push(
                                    (first + 1 + rng.int(resources.len() - 1)) % resources.len(),
                                );
                            }
                            OptionClue {
                                code: index as u16 + 1,
                                resources: ids.into(),
                            }
                        })
                        .collect();
                    Group {
                        start,
                        dirs: if pair { vec![6, 8] } else { vec![6] }.into(),
                        options,
                    }
                })
                .collect::<Vec<_>>();
            let view = || ProblemView {
                groups: &groups,
                resources: &resources,
            };
            let full =
                diagnose_problem_below(view(), &control, Some(&mut cache), f64::INFINITY).unwrap();
            let score = (5 * full.bad + 3 * full.unmatched) as f64;
            for cutoff in [0.0, score / 2.0, score, score + 0.01, score + 1.0] {
                let limited = diagnose_problem_below(view(), &control, Some(&mut cache), cutoff);
                assert_eq!(limited.is_some(), score < cutoff);
                if let Some(actual) = limited {
                    assert_eq!(
                        (
                            actual.bad,
                            actual.unmatched,
                            actual.choices,
                            actual.exhaustive,
                            actual.focus
                        ),
                        (
                            full.bad,
                            full.unmatched,
                            full.choices,
                            full.exhaustive,
                            full.focus.clone()
                        )
                    );
                }
            }
        }
    }
}

#[cfg(test)]
mod capacity_tests {
    use super::*;
    #[test]
    fn alternating_paths_preserve_spare_choices_and_identify_required_resources() {
        let options = [vec![0, 1], vec![1, 2], vec![3], vec![4, 5], vec![4, 5]];
        let groups: Vec<_> = options
            .iter()
            .enumerate()
            .map(|(start, rs)| Group {
                start,
                dirs: vec![6].into(),
                options: rs
                    .iter()
                    .enumerate()
                    .map(|(o, &r)| OptionClue {
                        code: o as u16 + 1,
                        resources: vec![r].into(),
                    })
                    .collect(),
            })
            .collect();
        let (size, essential) = single_capacity(&groups, &[2, 0, 1, 3, 4], 7);
        assert_eq!(size, 5);
        assert_eq!(essential, vec![3, 4, 5]);
    }
}

#[cfg(test)]
mod warm_capacity_tests {
    use super::*;
    #[test]
    fn a_feasible_greedy_prefix_can_be_reassigned_to_reach_full_capacity() {
        let groups: Vec<Group> = [vec![0, 1], vec![1, 2], vec![0]]
            .into_iter()
            .enumerate()
            .map(|(start, rs)| Group {
                start,
                dirs: vec![6].into(),
                options: rs
                    .into_iter()
                    .enumerate()
                    .map(|(i, r)| OptionClue {
                        code: 1 + i as u16,
                        resources: vec![r].into(),
                    })
                    .collect(),
            })
            .collect();
        let mut claims = vec![2, 1, NONE, NONE];
        let mut selected = vec![None, Some(0), Some(0)];
        let mut seen = vec![0; 4];
        assert_eq!(
            single_capacity_from(&groups, &[2, 0, 1], &mut claims, &mut selected, &mut seen),
            single_capacity(&groups, &[2, 0, 1], 4)
        );
    }
}
