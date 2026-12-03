use crate::model::*;
use crate::topology::{fits, matching_arrows};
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
    starts: Vec<usize>,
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
    scratch.by_cell.fill(NONE);
    scratch.resources.clear();
    scratch.resources.resize(pictures.len(), None);
    let by_cell = &mut scratch.by_cell;
    let resources = &mut scratch.resources;
    for (id, p) in pictures.iter().enumerate() {
        for r in p.row..p.row + p.height {
            for c in p.col..p.col + p.width {
                by_cell[r * mask.cols + c] = id;
            }
        }
    }
    for (i, &cell) in mask.cells.iter().enumerate() {
        if cell == CLUE && by_cell[i] == NONE {
            by_cell[i] = resources.len();
            resources.push(Some(i));
        }
    }
    scratch.starts.resize(mask.cells.len(), NONE);
    scratch.starts.fill(NONE);
    let starts = &mut scratch.starts;
    let groups = &mut scratch.groups;
    let mut active_groups = 0;
    for slot in e.slots(arrows) {
        let i = slot.start;
        if starts[i] == NONE {
            starts[i] = active_groups;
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
        groups[starts[i]].dirs.push(if slot.down { 8 } else { 6 });
    }
    for group in &mut groups[..active_groups] {
        for arrow in matching_arrows(arrows, group.dirs.as_slice()) {
            if !fits(mask, group.start, arrow) {
                continue;
            }
            let ids: ResourceIds = arrow
                .offsets
                .iter()
                .map(|p| by_cell[mask.offset(group.start, p[0], p[1]).unwrap()])
                .collect();
            if ids.contains(&NONE) || (ids.len() == 2 && ids[0] == ids[1]) {
                continue;
            }
            group.options.push(OptionClue {
                code: arrow.code,
                resources: ids,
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
    answers: &[Vec<usize>],
    seen: &mut [usize],
    stamp: usize,
    claimed: &mut [usize],
) -> bool {
    for &r in &answers[id] {
        if seen[r] == stamp {
            continue;
        }
        seen[r] = stamp;
        if claimed[r] == NONE || relaxed_augment(claimed[r], answers, seen, stamp, claimed) {
            claimed[r] = id;
            return true;
        }
    }
    false
}
struct Component<'a> {
    groups: &'a [Group],
    singles: Vec<usize>,
    doubles: Vec<usize>,
    reserved: Vec<bool>,
    reserved_count: usize,
    claimed: Vec<usize>,
    single_selected: Vec<Option<usize>>,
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
    fn search(&mut self, index: usize) {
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
            self.singles();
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
            self.search(index + 1);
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
            self.search(index + 1);
        }
    }
}
#[derive(Clone)]
struct CachedComponent {
    selected: Vec<Option<usize>>,
    choices: usize,
    exhaustive: bool,
}
#[derive(Default)]
pub struct MatchingCache {
    entries: HashMap<Vec<usize>, CachedComponent>,
    order: VecDeque<Vec<usize>>,
    key_words: usize,
    problem_scratch: ProblemScratch,
    owners_scratch: Vec<Vec<usize>>,
    owner_seen_scratch: Vec<usize>,
    component_scratch: Vec<usize>,
    resource_ids_scratch: Vec<usize>,
    key_scratch: Vec<usize>,
    pub hits: usize,
}
impl MatchingCache {
    fn insert(&mut self, key: Vec<usize>, value: CachedComponent) {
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
    mut cache: Option<&mut MatchingCache>,
) -> Match {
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
    let mut resource_marks = vec![NONE; resource_count];
    let mut resource_local = vec![NONE; resource_count];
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
        // Solve each conflict component in its own compact index space. Most components
        // contain one or two starts; global-sized work arrays made those quadratic.
        resource_ids.sort_unstable();
        for (local, &global) in resource_ids.iter().enumerate() {
            resource_local[global] = local;
        }
        // Resource ranks and component order fully describe this subproblem.
        // Include the remaining shared branch budget: a truncated result is not
        // interchangeable with an exact result or a result from a larger budget.
        let cacheable = component.len() <= 8;
        if let Some(cache) = cache.as_deref_mut().filter(|_| cacheable) {
            key.clear();
            key.extend([
                max_choices.saturating_sub(choices),
                usize::from(require_all),
                resource_ids.len(),
                component.len(),
            ]);
            for &g in &component {
                key.extend([groups[g].dirs.len, groups[g].options.len()]);
                for option in &groups[g].options {
                    key.push(option.resources.len());
                    key.extend(option.resources.iter().map(|&r| resource_local[r]));
                }
            }
            if let Some(saved) = cache.entries.get(key.as_slice()) {
                for (&global, &choice) in component.iter().zip(&saved.selected) {
                    selected[global] = choice;
                }
                choices += saved.choices;
                exhaustive &= saved.exhaustive;
                cache.hits += 1;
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
            let mut answers = Vec::new();
            for &g in &local_ids {
                for dir in 0..groups[g].dirs.len {
                    let mut ids = Vec::new();
                    for o in &groups[g].options {
                        let r = o.resources[dir];
                        if !ids.contains(&r) {
                            ids.push(r);
                        }
                    }
                    answers.push(ids);
                }
            }
            let mut claimed = vec![NONE; resource_count];
            let mut seen = vec![NONE; resource_count];
            for id in 0..answers.len() {
                relaxed_augment(id, &answers, &mut seen, id, &mut claimed);
            }
            state.upper = claimed.iter().filter(|&&g| g != NONE).count();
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
                        selected: local_ids.iter().map(|&id| state.best[id]).collect(),
                        choices: *state.choices - choices_before,
                        exhaustive: !state.truncated || state.best_count == state.upper as isize,
                    },
                );
            }
        }
        for (&local, &global) in local_ids.iter().zip(&component) {
            selected[global] = state.best[local];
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
    Match {
        selected,
        exhaustive,
        choices,
    }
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
    mut cache: Option<&mut MatchingCache>,
) -> Diagnostic {
    let mut scratch = cache
        .as_deref_mut()
        .map(|cache| std::mem::take(&mut cache.problem_scratch))
        .unwrap_or_default();
    let p = problem_into(e, pictures, arrows, &mut scratch);
    let matched = match_groups_cached(
        p.groups,
        p.resources.len(),
        16,
        false,
        control,
        cache.as_deref_mut(),
    );
    let mut possible = vec![false; p.resources.len()];
    let mut used = possible.clone();
    for (g, group) in p.groups.iter().enumerate() {
        for o in &group.options {
            for &r in &o.resources {
                possible[r] = true;
            }
        }
        if let Some(o) = matched.selected[g] {
            for &r in &group.options[o].resources {
                used[r] = true;
            }
        }
    }
    let no_option: Vec<_> = p
        .groups
        .iter()
        .filter(|g| g.options.is_empty())
        .map(|g| g.start)
        .collect();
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
    let result = Diagnostic {
        answers: p.groups.iter().map(|g| g.dirs.len).sum(),
        resources: p.resources.len(),
        doubles: p.groups.iter().filter(|g| g.dirs.len == 2).count(),
        bad: no_option.len() + possible.iter().filter(|&&v| !v).count(),
        unmatched: matched.selected.iter().filter(|o| o.is_none()).count(),
        focus,
        exhaustive: matched.exhaustive,
        choices: matched.choices,
    };
    // Groups beyond the active view retain only owned allocations, never an
    // Evaluation reference. Bound all retained buffers for synthetic inputs.
    if let Some(cache) = cache {
        if scratch.by_cell.capacity() <= 4096
            && scratch.starts.capacity() <= 4096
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
