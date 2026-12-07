use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, OnceLock,
};
use std::time::{Duration, Instant};

pub const LETTER: u8 = b'*';
pub const CLUE: u8 = b'#';
pub const CUTOUT: u8 = b'%';
pub const NONE: usize = usize::MAX;
pub const MAX_ANSWER_LENGTH: usize = 18;
pub const MAX_FORECAST_ANSWER_LENGTH: usize = 11;
pub const ANSWER_LENGTH_BUCKETS: usize = MAX_ANSWER_LENGTH + 1;
pub type Diagnostics = BTreeMap<String, f64>;
pub fn bump(d: &mut Diagnostics, key: &str, count: usize) {
    *d.entry(key.into()).or_default() += count as f64;
}

#[derive(Clone, Deserialize, Serialize, Debug, PartialEq, Eq)]
pub struct Picture {
    pub row: usize,
    pub col: usize,
    pub width: usize,
    pub height: usize,
}
#[derive(Clone, Deserialize)]
pub struct Size {
    pub width: usize,
    pub height: usize,
}
#[derive(Deserialize)]
#[serde(tag = "mode", rename_all = "lowercase")]
pub enum Pictures {
    Auto { count: usize },
    Manual { items: Vec<Size> },
    Fixed { items: Vec<Picture> },
}
impl Pictures {
    pub fn fixed(&self) -> Option<&[Picture]> {
        match self {
            Self::Fixed { items } => Some(items),
            _ => None,
        }
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub rows: usize,
    pub cols: usize,
    pub pictures: Pictures,
    pub cutout_preset_id: String,
    pub cutout_cells: Option<Vec<[usize; 2]>>,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Arrow {
    pub code: u16,
    pub directions: Vec<u8>,
    pub offsets: Vec<[isize; 2]>,
    pub render_directions: Vec<u8>,
}
fn clue_row(cells: &[u8]) -> u64 {
    cells
        .iter()
        .enumerate()
        .fold(0, |bits, (c, &cell)| bits | (u64::from(cell == CLUE) << c))
}
// The validated maximum is 40 columns and 40 rows. The extra border
// bits and rows represent off-board neighbors, including at the corners.
pub struct ClueRows([u64; 42]);
impl ClueRows {
    pub fn new(mask: &Mask) -> Self {
        let mut rows = [0; 42];
        for (r, row) in mask.cells.chunks_exact(mask.cols).enumerate() {
            rows[r + 1] = clue_row(row) << 1;
        }
        Self(rows)
    }
    pub fn row(&self, r: usize) -> u64 {
        self.0[r + 1] >> 1
    }
    pub fn neighborhood(&self, r: usize, c: usize) -> usize {
        (((self.0[r] >> c) & 7)
            | (((self.0[r + 1] >> c) & 7) << 3)
            | (((self.0[r + 2] >> c) & 7) << 6)) as usize
    }
}
#[derive(Clone, Copy)]
pub struct NeighborOption {
    pub code: u16,
    pub first: u8,
    pub second: Option<u8>,
}
#[derive(Clone)]
// Each 3×3 neighborhood has 512 possible clue masks. Store a single list of
// valid arrows in wire order for each direction set and mask. Photo aliases
// are checked later when the offsets are mapped to actual resource IDs.
pub struct NeighborLookup {
    starts: Vec<u32>,
    options: Vec<NeighborOption>,
}
impl NeighborLookup {
    fn new(table: &ArrowTable) -> Self {
        let mut starts = Vec::with_capacity(8 * 512 + 1);
        let mut options = Vec::new();
        for direction in &table.by_directions {
            let prepared: Vec<_> = direction
                .iter()
                .filter_map(|&id| {
                    let a = &table.arrows[id];
                    if !(1..=2).contains(&a.offsets.len())
                        || a.offsets.iter().flatten().any(|v| !(-1..=1).contains(v))
                    {
                        return None;
                    }
                    let index = |[dr, dc]: [isize; 2]| ((dr + 1) * 3 + dc + 1) as u8;
                    let first = index(a.offsets[0]);
                    let second = a.offsets.get(1).copied().map(index);
                    let required = (1usize << first) | second.map_or(0, |p| 1 << p);
                    Some((
                        required,
                        NeighborOption {
                            code: a.code,
                            first,
                            second,
                        },
                    ))
                })
                .collect();
            for mask in 0..512 {
                starts.push(options.len() as u32);
                options.extend(
                    prepared.iter().filter_map(|&(required, opt)| {
                        (mask & required == required).then_some(opt)
                    }),
                );
            }
        }
        starts.push(options.len() as u32);
        Self { starts, options }
    }
    pub fn get(&self, direction: u8, mask: usize) -> &[NeighborOption] {
        let at = (direction as usize) * 512 + mask;
        &self.options[self.starts[at] as usize..self.starts[at + 1] as usize]
    }
}
// The wire format remains the arrow array; lookup tables are compiled once per request.
#[derive(Clone, Deserialize)]
#[serde(from = "Vec<Arrow>")]
pub struct ArrowTable {
    arrows: Vec<Arrow>,
    by_code: [usize; 256],
    by_directions: [Vec<usize>; 8],
    neighbors: OnceLock<NeighborLookup>,
}
fn direction_mask(dirs: &[u8]) -> usize {
    dirs.iter().fold(0, |mask, dir| {
        mask | match dir {
            2 => 1,
            6 => 2,
            8 => 4,
            _ => 0,
        }
    })
}
impl From<Vec<Arrow>> for ArrowTable {
    fn from(arrows: Vec<Arrow>) -> Self {
        let mut table = Self {
            arrows,
            by_code: [NONE; 256],
            by_directions: Default::default(),
            neighbors: OnceLock::new(),
        };
        for (index, arrow) in table.arrows.iter().enumerate() {
            if let Some(entry) = table.by_code.get_mut(arrow.code as usize) {
                if *entry == NONE {
                    *entry = index;
                }
            }
            table.by_directions[direction_mask(&arrow.directions)].push(index);
        }
        table
    }
}
impl std::ops::Deref for ArrowTable {
    type Target = [Arrow];
    fn deref(&self) -> &Self::Target {
        &self.arrows
    }
}
impl ArrowTable {
    pub fn neighbors(&self) -> &NeighborLookup {
        self.neighbors.get_or_init(|| NeighborLookup::new(self))
    }
    pub fn get_code(&self, code: u16) -> Option<&Arrow> {
        self.by_code
            .get(code as usize)
            .and_then(|&index| self.arrows.get(index))
    }
    #[cfg(test)]
    pub fn matching(&self, dirs: &[u8]) -> impl Iterator<Item = &Arrow> {
        self.by_directions[direction_mask(dirs)]
            .iter()
            .map(|&index| &self.arrows[index])
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Input {
    pub request: Request,
    pub rng_position: u32,
    pub weights: Option<BTreeMap<usize, f64>>,
    pub dictionary_counts: Option<BTreeMap<usize, usize>>,
    #[serde(default)]
    pub fingerprints: Vec<String>,
    #[serde(default)]
    pub diversity_fingerprints: Vec<String>,
    #[serde(default = "default_attempts")]
    pub attempt_budget: usize,
    #[serde(default = "default_pool")]
    pub pool_size: usize,
    #[serde(default)]
    pub adaptive_search: bool,
    #[serde(default)]
    pub profile: bool,
    #[serde(default)]
    pub optimal_geometry: bool,
    #[serde(default = "default_true")]
    pub regional_repair: bool,
    pub mask_family: Option<String>,
    pub arrows: ArrowTable,
    pub max_ms: Option<f64>,
}
fn default_attempts() -> usize {
    6
}
fn default_pool() -> usize {
    1
}
fn default_true() -> bool {
    true
}
impl Input {
    pub fn validate(&self) -> Result<(), String> {
        let r = &self.request;
        if !(5..=40).contains(&r.rows) || !(5..=40).contains(&r.cols) {
            return Err("grid dimensions must be from 5 to 40".into());
        }
        if let Some(pictures) = r.pictures.fixed() {
            validate_fixed_geometry(r, pictures)?;
        } else if r.cutout_preset_id.starts_with("source-") {
            let cells = r
                .cutout_cells
                .as_deref()
                .ok_or("missing source cutout mask")?;
            if cells.is_empty()
                || cells.len() >= r.rows * r.cols
                || cells
                    .iter()
                    .any(|&[row, col]| row >= r.rows || col >= r.cols)
                || cells.iter().collect::<HashSet<_>>().len() != cells.len()
            {
                return Err("invalid source cutout mask".into());
            }
        } else {
            if ![
                "none",
                "corner",
                "opposite-corners",
                "edge-bite",
                "opposite-edge-bites",
                "stepped-corner",
                "center-window",
            ]
            .contains(&r.cutout_preset_id.as_str())
            {
                return Err("unknown cutout preset".into());
            }
            if r.cutout_cells.is_some() {
                return Err("unexpected source cutout mask".into());
            }
        }
        let sizes = match &r.pictures {
            Pictures::Auto { count } => {
                if *count > 20 {
                    return Err("too many pictures".into());
                }
                None
            }
            Pictures::Manual { items } => Some(items),
            Pictures::Fixed { .. } => None,
        };
        if let Some(items) = sizes {
            if items.len() > 20
                || items.iter().any(|s| {
                    (s.width, s.height) != (3, 3)
                        && (!(4..=40).contains(&s.width) || !(4..=40).contains(&s.height))
                })
            {
                return Err("invalid picture dimensions".into());
            }
        }
        if self.attempt_budget > 5000 || self.pool_size == 0 || self.pool_size > 150 {
            return Err("invalid search budget".into());
        }
        if self.rng_position == 0 {
            return Err("random state must be nonzero".into());
        }
        if let Some(family) = &self.mask_family {
            if !["periodic", "banded", "woven"].contains(&family.as_str()) {
                return Err("unknown mask family".into());
            }
        }
        if self
            .weights
            .as_ref()
            .is_some_and(|w| w.values().any(|v| !v.is_finite() || *v < 0.0))
        {
            return Err("invalid length weights".into());
        }
        if self.max_ms.is_some_and(|ms| !ms.is_finite() || ms < 0.0) {
            return Err("invalid deadline".into());
        }
        if self.arrows.is_empty()
            || self.arrows.len() > 256
            || self.arrows.iter().any(|a| {
                a.code == 0
                    || a.code > 255
                    || a.directions.is_empty()
                    || a.directions.iter().any(|d| ![2, 6, 8].contains(d))
                    || a.render_directions.iter().any(|d| ![6, 8].contains(d))
                    || a.directions.len() != a.offsets.len()
                    || a.directions.len() > 2
                    || a.offsets
                        .iter()
                        .any(|p| !(-1..=1).contains(&p[0]) || !(-1..=1).contains(&p[1]))
            })
        {
            return Err("invalid arrow table".into());
        }
        Ok(())
    }
}

fn validate_fixed_geometry(request: &Request, pictures: &[Picture]) -> Result<(), String> {
    let (rows, cols) = (request.rows, request.cols);
    let cutouts = request
        .cutout_cells
        .as_deref()
        .ok_or("missing fixed cutout mask")?;
    if pictures.len() > 20 || cutouts.len() > rows * cols {
        return Err("invalid fixed geometry".into());
    }
    let mut occupied = HashSet::new();
    for &[row, col] in cutouts {
        if row >= rows || col >= cols || !occupied.insert((row, col)) {
            return Err("invalid fixed cutout cells".into());
        }
    }
    for p in pictures {
        if p.row >= rows
            || p.col >= cols
            || !(3..=cols - p.col).contains(&p.width)
            || !(3..=rows - p.row).contains(&p.height)
        {
            return Err("invalid fixed photo bounds".into());
        }
        for row in p.row..p.row + p.height {
            for col in p.col..p.col + p.width {
                if !occupied.insert((row, col)) {
                    return Err("overlapping fixed geometry".into());
                }
            }
        }
    }
    if occupied.len() == rows * cols {
        return Err("fixed geometry leaves no word cells".into());
    }
    Ok(())
}
#[derive(Clone)]
pub struct Mask {
    pub rows: usize,
    pub cols: usize,
    pub cells: Vec<u8>,
}
impl Mask {
    pub fn at(&self, r: isize, c: isize) -> Option<usize> {
        if r >= 0 && c >= 0 && r < (self.rows as isize) && c < (self.cols as isize) {
            Some(r as usize * self.cols + c as usize)
        } else {
            None
        }
    }
    pub fn offset(&self, cell: usize, dr: isize, dc: isize) -> Option<usize> {
        self.at(
            (cell / self.cols) as isize + dr,
            (cell % self.cols) as isize + dc,
        )
    }
    pub fn barrier(&self, cell: usize) -> bool {
        self.cells[cell] != LETTER
    }
    pub fn flip(&mut self, cell: usize) {
        self.cells[cell] = if self.cells[cell] == CLUE {
            LETTER
        } else {
            CLUE
        };
    }
    pub fn key(&self) -> Vec<u8> {
        self.cells.clone()
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Run {
    pub start: usize,
    pub down: bool,
    pub length: usize,
}
impl Run {
    pub fn cells(&self, cols: usize) -> impl Iterator<Item = usize> {
        let start = self.start;
        let stride = if self.down { cols } else { 1 };
        (0..self.length).map(move |offset| start + offset * stride)
    }
}
#[derive(Clone)]
pub struct Evaluation {
    pub mask: Mask,
    pub runs: Vec<Run>,
    pub codes: Vec<u16>,
    pub intersections: usize,
    pub distribution: [usize; ANSWER_LENGTH_BUCKETS],
    pub valid: bool,
    pub rendered_slots: OnceLock<Vec<Run>>,
}
impl Evaluation {
    pub fn slots(&self, arrows: &ArrowTable) -> &[Run] {
        self.rendered_slots.get_or_init(|| self.scan_slots(arrows))
    }
    pub fn scan_slots(&self, arrows: &ArrowTable) -> Vec<Run> {
        let mut slots = Vec::new();
        for start in 0..self.codes.len() {
            if self.codes[start] == 0 {
                continue;
            }
            let Some(arrow) = arrows.get_code(self.codes[start]) else {
                continue;
            };
            for &dir in &arrow.render_directions {
                let down = dir == 8;
                let (dr, dc) = if down { (1, 0) } else { (0, 1) };
                if self
                    .mask
                    .offset(start, -dr, -dc)
                    .is_some_and(|p| !self.mask.barrier(p))
                {
                    continue;
                }
                let mut length = 0;
                let mut pos = Some(start);
                while let Some(p) = pos {
                    if self.mask.barrier(p) {
                        break;
                    }
                    length += 1;
                    pos = self.mask.offset(p, dr, dc);
                }
                if length >= 2 {
                    slots.push(Run {
                        start,
                        down,
                        length,
                    });
                }
            }
        }
        slots
    }
}
#[derive(Clone, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Quality {
    pub quality_version: u8,
    pub length_deviation: f64,
    pub isolated_clue_share: f64,
    pub double_arrow_count: usize,
    pub spatial_imbalance: f64,
    pub picture_imbalance: f64,
    pub repetition: f64,
    pub bottleneck_share: f64,
    pub edge_direction_penalty: f64,
    pub edge_direction_deficit: usize,
    pub top_edge_along_words: usize,
    pub left_edge_along_words: usize,
    pub quality_score: f64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub slot_count: usize,
    pub intersections: usize,
    pub rows: usize,
    pub cols: usize,
    pub mask: Vec<String>,
    pub codes: Vec<Vec<u16>>,
    pub pictures: Vec<Picture>,
    pub orientation: String,
    pub fingerprint: String,
    pub quality: Quality,
    pub regional_repair_count: usize,
    pub mask_family: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Output {
    pub candidate: Option<Candidate>,
    pub rng_position: u32,
    pub diagnostics: Diagnostics,
    pub stopped: bool,
}

pub struct Rng(pub u32);
impl Rng {
    pub fn next(&mut self) -> f64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.0 = x;
        x as f64 / 4294967296.0
    }
    pub fn int(&mut self, n: usize) -> usize {
        (self.next() * n.max(1) as f64).floor() as usize
    }
}
pub struct Control {
    pub flag: Arc<AtomicBool>,
    pub deadline: Option<Instant>,
}
impl Control {
    pub fn new(flag: Arc<AtomicBool>, ms: Option<f64>) -> Self {
        Self {
            flag,
            deadline: ms
                .map(|v| Instant::now() + Duration::from_secs_f64(v.min(86_400_000.0) / 1000.0)),
        }
    }
    pub fn stopped(&self) -> bool {
        self.flag.load(Ordering::Relaxed) || self.deadline.is_some_and(|d| Instant::now() >= d)
    }
}
pub fn weight(w: Option<&BTreeMap<usize, f64>>, len: usize) -> f64 {
    w.and_then(|m| m.get(&len)).copied().unwrap_or(0.0)
}
pub const LARGE_TEMPLATE_AREA: usize = 600;

/// Large boards require enough balancing moves before discarding a promising mask.
pub fn balance_iteration_budget(area: usize) -> usize {
    area.div_ceil(if area >= LARGE_TEMPLATE_AREA { 4 } else { 12 })
        .clamp(24, 180)
}
pub fn double_target(n: usize) -> usize {
    ((n as f64 * 0.035).round() as usize).min(20)
}
