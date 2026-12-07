use napi::bindgen_prelude::*;
use napi::Status;
use napi::threadsafe_function::{ThreadSafeCallContext, ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi_derive::napi;
use rayon::{ThreadPool, prelude::*};
use serde::{Deserialize, Serialize};
use std::cmp::Reverse;
use std::collections::{hash_map::Entry, BTreeMap, HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SlotInput {
  allowed_words: Option<Vec<String>>,
  len: usize,
  cells: Vec<[usize; 2]>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct SolveOptionsInput {
  shuffle: Option<bool>,
  lcv: Option<bool>,
  lcv_priority_slack: Option<i32>,
  restarts: Option<usize>,
  unique_words: Option<bool>,
  split_components: Option<bool>,
  max_ms: Option<u64>,
  max_nodes: Option<u64>,
  parallel_restarts: Option<usize>,
  log_every_ms: Option<u64>,
  log_every_nodes: Option<u64>,
  label: Option<String>,
  debug_dlx: Option<bool>,
  progress_stdout: Option<bool>,
  fail_stdout: Option<bool>,
  word_priority: Option<HashMap<String, i64>>,
  strong_propagation: Option<bool>,
  seed: Option<u64>,
  search_portfolio: Option<bool>,
  first_solution: Option<bool>,
  dlx_preprocess: Option<bool>,
  dlx_legacy_heuristic: Option<bool>,
  required_words: Option<BTreeMap<String, HashSet<usize>>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SolveInput {
  rows: Vec<String>,
  slots: Vec<SlotInput>,
  dict: HashMap<String, Vec<String>>,
  options: Option<SolveOptionsInput>,
}

#[derive(Clone)]
struct Slot {
  allowed_words: Option<HashSet<Vec<char>>>,
  id: usize,
  len: usize,
  cells: Vec<(usize, usize)>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum CspRestartOrder {
  Original,
  SupportFirst,
  ReverseTies,
}

#[derive(Clone)]
struct ResolveOptions {
  shuffle: bool,
  lcv: bool,
  lcv_priority_slack: i32,
  restarts: usize,
  unique_words: bool,
  split_components: bool,
  max_ms: Option<u64>,
  max_nodes: Option<u64>,
  parallel_restarts: usize,
  log_every_ms: u64,
  log_every_nodes: u64,
  label: Option<String>,
  debug_dlx: bool,
  progress_stdout: bool,
  fail_stdout: bool,
  word_priority: Option<HashMap<String, i64>>,
  strong_propagation: bool,
  seed: Option<u64>,
  search_portfolio: bool,
  first_solution: bool,
  dlx_preprocess: bool,
  dlx_legacy_heuristic: bool,
  required_words: BTreeMap<String, HashSet<usize>>,
  stop_flag: Option<Arc<AtomicBool>>,
  csp_restart_order: CspRestartOrder,
}

#[derive(Clone)]
struct Dict {
  words: Vec<Vec<String>>,
  chars: Vec<Vec<Vec<char>>>,
  max_len: usize,
}

struct IndexCell {
  bits: Vec<u64>,
  count: usize,
}

struct WordIndex {
  pos_index: Vec<Vec<HashMap<char, IndexCell>>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Cross {
  other: usize,
  i_self: usize,
  i_other: usize,
}

static RAYON_POOL_CACHE: OnceLock<Mutex<HashMap<usize, Arc<ThreadPool>>>> = OnceLock::new();

fn get_or_create_thread_pool(num_threads: usize) -> Option<Arc<ThreadPool>> {
  let cache = RAYON_POOL_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
  if let Ok(mut pools) = cache.lock() {
    if let Some(pool) = pools.get(&num_threads) {
      return Some(Arc::clone(pool));
    }
    let built = rayon::ThreadPoolBuilder::new()
      .num_threads(num_threads)
      .build()
      .ok()?;
    let pool = Arc::new(built);
    pools.insert(num_threads, Arc::clone(&pool));
    return Some(pool);
  }
  rayon::ThreadPoolBuilder::new()
    .num_threads(num_threads)
    .build()
    .ok()
    .map(Arc::new)
}

struct DlxColumn {
  size: i32,
  left: usize,
  right: usize,
  primary: bool,
  color: Option<char>,
  weight: i32,
  head: usize,
}

struct DlxNode {
  column: usize,
  left: usize,
  right: usize,
  up: usize,
  down: usize,
  row_id: usize,
  color: Option<char>,
}

struct DlxRow {
  slot_id: usize,
  len: usize,
  word_idx: usize,
}

struct DlxMatrix {
  columns: Vec<DlxColumn>,
  nodes: Vec<DlxNode>,
  rows: Vec<DlxRow>,
  header: usize,
  undo_nodes: Vec<usize>,
}

struct SearchState {
  nodes: u64,
  backtracks: u64,
  zero_pick: u64,
  reject_intersect: u64,
  reject_forward: u64,
  start: Instant,
  aborted: bool,
  abort_reason: Option<&'static str>,
  last_fail: Option<FailInfo>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressLastPick {
  id: usize,
  len: usize,
  degree: usize,
  candidates: i32,
  pattern: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressStats {
  reject_intersect: u64,
  reject_forward: u64,
  zero_pick: u64,
  backtracks: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressPayload {
  label: Option<String>,
  attempt: usize,
  restarts: usize,
  engine: String,
  nodes: u64,
  elapsed_ms: u64,
  nodes_per_sec: u64,
  unfilled: usize,
  depth: usize,
  last_pick: Option<ProgressLastPick>,
  stats: ProgressStats,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FailSlot {
  id: usize,
  r: usize,
  c: usize,
  len: usize,
  dir: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FailDetail {
  slot: Option<FailSlot>,
  limit: Option<String>,
  column: Option<FailColumn>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FailPayload {
  #[serde(rename = "type")]
  kind: String,
  label: Option<String>,
  attempt: usize,
  engine: String,
  reason: String,
  detail: Option<FailDetail>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FailCell {
  r: usize,
  c: usize,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FailColumn {
  name: String,
  #[serde(rename = "type")]
  kind: String,
  slot: Option<FailSlot>,
  cell: Option<FailCell>,
  word: Option<String>,
}

#[derive(Clone)]
struct FailInfo {
  reason: &'static str,
  slot: Option<FailSlot>,
  column: Option<FailColumn>,
  limit: Option<&'static str>,
}

#[derive(Clone)]
enum ColumnMeta {
  Other(String),
  Slot(FailSlot),
  Cell(usize, usize),
  Word(String),
}

fn slot_to_fail(slot: &Slot) -> FailSlot {
  let (r0, c0) = slot.cells.get(0).copied().unwrap_or((0, 0));
  let dir = if slot.cells.len() > 1 {
    let (r1, c1) = slot.cells[1];
    if r1 == r0 && c1 != c0 { "right" } else { "down" }
  } else {
    "right"
  };
  FailSlot {
    id: slot.id,
    r: r0,
    c: c0,
    len: slot.len,
    dir: dir.to_string(),
  }
}

fn meta_to_fail_column(meta: &ColumnMeta) -> FailColumn {
  match meta {
    ColumnMeta::Slot(slot) => FailColumn {
      name: format!("slot:{}", slot.id),
      kind: "slot".to_string(),
      slot: Some(slot.clone()),
      cell: None,
      word: None,
    },
    ColumnMeta::Cell(r, c) => FailColumn {
      name: format!("cell:{},{}", r, c),
      kind: "cell".to_string(),
      slot: None,
      cell: Some(FailCell { r: *r, c: *c }),
      word: None,
    },
    ColumnMeta::Word(word) => FailColumn {
      name: format!("word:{}", word),
      kind: "word".to_string(),
      slot: None,
      cell: None,
      word: Some(word.clone()),
    },
    ColumnMeta::Other(name) => FailColumn {
      name: name.clone(),
      kind: "other".to_string(),
      slot: None,
      cell: None,
      word: None,
    },
  }
}

trait ProgressEmitter {
  fn emit(&mut self, json: String);
}

struct DirectEmitter<'a> {
  env: &'a Env,
  callback: &'a JsFunction,
}

impl<'a> ProgressEmitter for DirectEmitter<'a> {
  fn emit(&mut self, json: String) {
    if let Ok(js_str) = self.env.create_string(&json) {
      let args = [js_str];
      let _ = self.callback.call(None, &args);
    }
  }
}

struct TsfnEmitter {
  callback: Arc<ThreadsafeFunction<String>>,
  call_mode: ThreadsafeFunctionCallMode,
  debug: bool,
  logged: bool,
}

impl ProgressEmitter for TsfnEmitter {
  fn emit(&mut self, json: String) {
    let status = self.callback.call(Ok(json), self.call_mode);
    if self.debug && !self.logged {
      eprintln!("[native-dlx] tsfn call status: {:?}", status);
      self.logged = true;
    }
    if self.debug && status != Status::Ok {
      eprintln!("[native-dlx] tsfn call error: {:?}", status);
    }
  }
}

struct ProgressCtx<'a> {
  emitter: Option<Box<dyn ProgressEmitter + 'a>>,
  label: Option<String>,
  attempt: usize,
  restarts: usize,
  engine: &'static str,
  total_slots: usize,
  next_log_at: u64,
  next_log_node: u64,
  log_every_ms: u64,
  log_every_nodes: u64,
  stdout: bool,
  fail_stdout: bool,
}

#[derive(Clone, Copy)]
struct ProgressLastPickRef<'a> {
  id: usize,
  len: usize,
  degree: usize,
  candidates: i32,
  pattern: &'a str,
}

struct Rng {
  state: u64,
}

impl Rng {
  fn new(seed: u64) -> Self {
    Self { state: seed }
  }

  fn next_u32(&mut self) -> u32 {
    // xorshift64
    let mut x = self.state;
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    self.state = x;
    (x & 0xffff_ffff) as u32
  }

  fn gen_range(&mut self, max: usize) -> usize {
    if max <= 1 {
      return 0;
    }
    (self.next_u32() as usize) % max
  }

  fn shuffle<T>(&mut self, arr: &mut [T]) {
    if arr.len() < 2 {
      return;
    }
    for i in (1..arr.len()).rev() {
      let j = self.gen_range(i + 1);
      arr.swap(i, j);
    }
  }
}

#[napi]
pub fn solve_dlx(env: Env, input_json: String, progress: Option<JsFunction>) -> Result<Option<Vec<String>>> {
  let mut input: SolveInput = serde_json::from_str(&input_json)
    .map_err(|e| Error::from_reason(format!("invalid input: {e}")))?;
  let options = resolve_options(input.options.take().unwrap_or_default());
  let _parallel_restarts = options.parallel_restarts.min(options.restarts).max(1);
  let use_tsfn = progress.is_some() && options.parallel_restarts > 1;
  let progress_tsfn = if use_tsfn {
    let cb = progress.as_ref().expect("progress callback missing");
    let tsfn: ThreadsafeFunction<String> = cb.create_threadsafe_function(1024, |ctx: ThreadSafeCallContext<String>| {
      let value = ctx.value;
      Ok(vec![ctx.env.create_string(&value)?.into_unknown()])
    })?;
    Some(Arc::new(tsfn))
  } else {
    None
  };
  Ok(solve_dlx_internal(Some(env), input, options, progress.as_ref(), progress_tsfn))
}

#[napi]
pub fn solve_dlx_async(
  _env: Env,
  input_json: String,
  progress: Option<JsFunction>,
) -> Result<AsyncTask<SolveDlxTask>> {
  let mut input: SolveInput = serde_json::from_str(&input_json)
    .map_err(|e| Error::from_reason(format!("invalid input: {e}")))?;
  let options = resolve_options(input.options.take().unwrap_or_default());
  let progress_tsfn = if let Some(cb) = progress {
    let tsfn: ThreadsafeFunction<String> = cb.create_threadsafe_function(1024, |ctx: ThreadSafeCallContext<String>| {
      let value = ctx.value;
      Ok(vec![ctx.env.create_string(&value)?.into_unknown()])
    })?;
    Some(Arc::new(tsfn))
  } else {
    None
  };
  Ok(AsyncTask::new(SolveDlxTask {
    input: Some(input),
    options,
    progress: progress_tsfn,
  }))
}

pub struct SolveDlxTask {
  input: Option<SolveInput>,
  options: ResolveOptions,
  progress: Option<Arc<ThreadsafeFunction<String>>>,
}

impl Task for SolveDlxTask {
  type Output = Option<Vec<String>>;
  type JsValue = Option<Vec<String>>;

  fn compute(&mut self) -> Result<Self::Output> {
    let input = self
      .input
      .take()
      .ok_or_else(|| Error::from_reason("missing input"))?;
    Ok(solve_dlx_internal(
      None,
      input,
      self.options.clone(),
      None,
      self.progress.clone(),
    ))
  }

  fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
    Ok(output)
  }
}

fn normalize_csp_options(mut options: ResolveOptions) -> ResolveOptions {
  if options.max_ms.is_none() && options.max_nodes.is_none() {
    options.restarts = 1;
    options.parallel_restarts = 1;
  }
  options
}

#[napi]
pub fn solve_csp(env: Env, input_json: String, progress: Option<JsFunction>) -> Result<Option<Vec<String>>> {
  let mut input: SolveInput = serde_json::from_str(&input_json)
    .map_err(|e| Error::from_reason(format!("invalid input: {e}")))?;
  let options = normalize_csp_options(resolve_options(input.options.take().unwrap_or_default()));
  let use_tsfn = progress.is_some() && options.parallel_restarts > 1;
  let progress_tsfn = if use_tsfn {
    let cb = progress.as_ref().expect("progress callback missing");
    let tsfn: ThreadsafeFunction<String> = cb.create_threadsafe_function(1024, |ctx: ThreadSafeCallContext<String>| {
      let value = ctx.value;
      Ok(vec![ctx.env.create_string(&value)?.into_unknown()])
    })?;
    Some(Arc::new(tsfn))
  } else {
    None
  };
  Ok(solve_csp_internal(Some(env), input, options, progress.as_ref(), progress_tsfn).rows)
}

#[napi]
pub fn solve_csp_async(
  _env: Env,
  input_json: String,
  progress: Option<JsFunction>,
  with_status: Option<bool>,
) -> Result<AsyncTask<SolveCspTask>> {
  let mut input: SolveInput = serde_json::from_str(&input_json)
    .map_err(|e| Error::from_reason(format!("invalid input: {e}")))?;
  let options = normalize_csp_options(resolve_options(input.options.take().unwrap_or_default()));
  let progress_tsfn = if let Some(cb) = progress {
    let tsfn: ThreadsafeFunction<String> = cb.create_threadsafe_function(1024, |ctx: ThreadSafeCallContext<String>| {
      let value = ctx.value;
      Ok(vec![ctx.env.create_string(&value)?.into_unknown()])
    })?;
    Some(Arc::new(tsfn))
  } else {
    None
  };
  Ok(AsyncTask::new(SolveCspTask {
    input: Some(input),
    options,
    progress: progress_tsfn,
    with_status: with_status.unwrap_or(false),
  }))
}

pub struct SolveCspTask {
  input: Option<SolveInput>,
  options: ResolveOptions,
  progress: Option<Arc<ThreadsafeFunction<String>>>,
  with_status: bool,
}

impl Task for SolveCspTask {
  type Output = CspSolveOutcome;
  type JsValue = Either<Option<Vec<String>>, CspSolveOutcome>;

  fn compute(&mut self) -> Result<Self::Output> {
    let input = self
      .input
      .take()
      .ok_or_else(|| Error::from_reason("missing input"))?;
    Ok(solve_csp_internal(
      None,
      input,
      self.options.clone(),
      None,
      self.progress.clone(),
    ))
  }

  fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
    Ok(if self.with_status { Either::B(output) } else { Either::A(output.rows) })
  }
}

#[napi(object)]
#[derive(Default)]
pub struct CspSolveOutcome {
  pub rows: Option<Vec<String>>,
  pub budget_exhausted: bool,
}

struct CspAttemptResult {
  grid: Vec<Vec<char>>,
  score: i64,
  optimal: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum CspAttemptFailure {
  BudgetExhausted,
  NoSolution,
  Interrupted,
}

fn solve_csp_internal(
  env: Option<Env>,
  input: SolveInput,
  mut options: ResolveOptions,
  progress_js: Option<&JsFunction>,
  progress_tsfn: Option<Arc<ThreadsafeFunction<String>>>,
) -> CspSolveOutcome {
  let slots: Vec<Slot> = input
    .slots
    .into_iter()
    .enumerate()
    .map(|(i, s)| Slot {
      id: i,
      allowed_words: s.allowed_words.map(|words| words.into_iter().map(|word| word.chars().collect()).collect()),
      len: s.len,
      cells: s.cells.into_iter().map(|c| (c[0], c[1])).collect(),
    })
    .collect();

  let dict = Arc::new(Dict::from_map(input.dict));
  if dict.max_len == 0 || slots.is_empty() {
    return CspSolveOutcome::default();
  }
  let full_dict_index = OnceLock::<WordIndex>::new();

  let components = if options.split_components && options.required_words.is_empty() {
    let (_, adjacency, _) = build_cross_data(&slots);
    let mut components = build_components(&slots, &adjacency);
    // Preserve the legacy traversal when earlier components reserve words for later ones.
    if !options.unique_words || components.len() == 1 {
      for component in &mut components {
        component.sort_unstable();
      }
    }
    components
  } else {
    vec![slots.iter().map(|s| s.id).collect()]
  };

  // A whole-grid non-shuffled restart with the same node budget is identical
  // unless another search policy or a wall-clock limit can change its traversal.
  let deterministic_restart = components.len() == 1
    && options.parallel_restarts == 1 && !options.shuffle
    && !options.search_portfolio && options.max_ms.is_none();
  let alternate_order = if options.restarts == 2 && options.parallel_restarts == 1
    && components.len() == 1 && options.strong_propagation && options.unique_words
    && !options.first_solution && !options.search_portfolio && options.required_words.is_empty()
  {
    if options.shuffle && options.lcv && options.lcv_priority_slack > 0 {
      CspRestartOrder::SupportFirst
    } else if deterministic_restart && !options.lcv && options.max_nodes.is_some() {
      CspRestartOrder::ReverseTies
    } else {
      CspRestartOrder::Original
    }
  } else {
    CspRestartOrder::Original
  };
  let restarts = if deterministic_restart && alternate_order == CspRestartOrder::Original {
    1
  } else {
    options.restarts
  };
  let parallel_restarts = options.parallel_restarts.min(restarts).max(1);
  if options.first_solution && parallel_restarts > 1 { options.stop_flag = Some(Arc::new(AtomicBool::new(false))); }
  let use_tsfn = progress_tsfn.is_some();
  let whole_grid = components.len() == 1 && components[0].len() == slots.len();

  if parallel_restarts > 1 {
    let rows = Arc::new(input.rows);
    let slots = Arc::new(slots);
    let components = Arc::new(components);
    let options = Arc::new(options);
    let progress = progress_tsfn.clone();
    let best = Mutex::new(None::<(i64, Vec<String>)>);
    let budget_exhausted = AtomicBool::new(false);
    let proved_no_solution = AtomicBool::new(false);

    let run = || {
      (1..=options.restarts).into_par_iter().for_each(|attempt| {
        if options.stop_flag.as_ref().is_some_and(|flag| flag.load(Ordering::Relaxed)) { return; }
        let solved = match progress.as_ref() {
          Some(tsfn) => solve_attempt_with_progress_tsfn_csp(
            tsfn,
            rows.as_ref(),
            slots.as_ref(),
            dict.as_ref(),
            &full_dict_index,
            components.as_ref(),
            options.as_ref(),
            attempt,
          ),
          None => solve_attempt_no_progress_csp(
            rows.as_ref(),
            slots.as_ref(),
            dict.as_ref(),
            &full_dict_index,
            components.as_ref(),
            options.as_ref(),
            attempt,
          ),
        };
        let CspAttemptResult { grid, score, .. } = match solved {
          Ok(ok) => ok,
          Err(failure) => {
            if failure == CspAttemptFailure::BudgetExhausted {
              budget_exhausted.store(true, Ordering::Relaxed);
            } else if whole_grid && failure == CspAttemptFailure::NoSolution {
              proved_no_solution.store(true, Ordering::Relaxed);
            }
            return;
          }
        };
        let as_strings = grid_to_strings(&grid);
        if let Ok(mut guard) = best.lock() {
          let replace = match guard.as_ref() {
            Some((best_score, _)) => score < *best_score,
            None => true,
          };
          if replace {
            *guard = Some((score, as_strings));
          }
          if let Some(flag) = &options.stop_flag { flag.store(true, Ordering::Relaxed); }
        }
      });
    };

    if let Some(pool) = get_or_create_thread_pool(parallel_restarts) {
      pool.install(run);
    } else {
      run();
    }

    let rows = best.into_inner().ok().flatten().map(|(_, rows)| rows);
    return CspSolveOutcome {
      budget_exhausted: rows.is_none()
        && budget_exhausted.into_inner() && !proved_no_solution.into_inner(),
      rows,
    };
  }

  let mut best: Option<(i64, Vec<String>)> = None;
  let mut budget_exhausted = false;
  for attempt in 1..=restarts {
    let solved = match (use_tsfn, progress_js, progress_tsfn.as_ref(), env.as_ref()) {
      (true, _, Some(tsfn), _) => solve_attempt_with_progress_tsfn_csp(
        tsfn,
        &input.rows,
        &slots,
        dict.as_ref(),
        &full_dict_index,
        &components,
        &options,
        attempt,
      ),
      (false, Some(cb), _, Some(env_ref)) => solve_attempt_with_progress_direct_csp(
        env_ref,
        cb,
        &input.rows,
        &slots,
        dict.as_ref(),
        &full_dict_index,
        &components,
        &options,
        attempt,
      ),
      _ => solve_attempt_no_progress_csp(
        &input.rows,
        &slots,
        dict.as_ref(),
        &full_dict_index,
        &components,
        &options,
        attempt,
      ),
    };
    let CspAttemptResult { grid, score, optimal } = match solved {
      Ok(ok) => ok,
      Err(failure) => {
        // With several components the conflict can depend on a word consumed
        // by a greedy earlier choice. With one whole grid, a proof is final.
        if failure == CspAttemptFailure::NoSolution && whole_grid {
          budget_exhausted = false;
          break;
        }
        let hit_budget = failure == CspAttemptFailure::BudgetExhausted;
        budget_exhausted |= hit_budget;
        if attempt == 1 && alternate_order != CspRestartOrder::Original && hit_budget {
          options.csp_restart_order = alternate_order;
        } else if deterministic_restart {
          break;
        }
        continue;
      }
    };
    let rows = grid_to_strings(&grid);
    let replace = match best.as_ref() {
      Some((best_score, _)) => score < *best_score,
      None => true,
    };
    if replace {
      best = Some((score, rows));
    }
    if options.first_solution || optimal || deterministic_restart {
      break;
    }
  }

  let rows = best.map(|(_, rows)| rows);
  CspSolveOutcome { budget_exhausted: rows.is_none() && budget_exhausted, rows }
}

fn solve_dlx_internal(
  env: Option<Env>,
  input: SolveInput,
  options: ResolveOptions,
  progress_js: Option<&JsFunction>,
  progress_tsfn: Option<Arc<ThreadsafeFunction<String>>>,
) -> Option<Vec<String>> {
  if options.debug_dlx {
    eprintln!(
      "[native-dlx] opts: restarts={} parallel={} logEveryMs={} logEveryNodes={} progress_js={} progress_tsfn={} progress_stdout={}",
      options.restarts,
      options.parallel_restarts,
      options.log_every_ms,
      options.log_every_nodes,
      progress_js.is_some(),
      progress_tsfn.is_some(),
      options.progress_stdout
    );
  }
  let slots: Vec<Slot> = input
    .slots
    .into_iter()
    .enumerate()
    .map(|(i, s)| Slot {
      id: i,
      allowed_words: s.allowed_words.map(|words| words.into_iter().map(|word| word.chars().collect()).collect()),
      len: s.len,
      cells: s.cells.into_iter().map(|c| (c[0], c[1])).collect(),
    })
    .collect();

  let dict = Arc::new(Dict::from_map(input.dict));
  if dict.max_len == 0 || slots.is_empty() {
    return None;
  }

  let components = if options.split_components && options.required_words.is_empty() {
    let (_, adjacency, _) = build_cross_data(&slots);
    build_components(&slots, &adjacency)
  } else {
    vec![slots.iter().map(|s| s.id).collect()]
  };

  let parallel_restarts = options.parallel_restarts.min(options.restarts).max(1);
  let use_tsfn = progress_tsfn.is_some();

  if parallel_restarts > 1 {
    let rows = Arc::new(input.rows);
    let slots = Arc::new(slots);
    let components = Arc::new(components);
    let options = Arc::new(options);
    let progress = progress_tsfn.clone();
    let found = Arc::new(AtomicBool::new(false));
    let result = Mutex::new(None);

    let run = || {
      (1..=options.restarts).into_par_iter().for_each(|attempt| {
        if found.load(Ordering::Acquire) {
          return;
        }
        let grid = match progress.as_ref() {
          Some(tsfn) => solve_attempt_with_progress_tsfn(
            tsfn,
            rows.as_ref(),
            slots.as_ref(),
            dict.as_ref(),
            components.as_ref(),
            options.as_ref(),
            attempt,
            Some(found.as_ref()),
          ),
          None => solve_attempt_no_progress(
            rows.as_ref(),
            slots.as_ref(),
            dict.as_ref(),
            components.as_ref(),
            options.as_ref(),
            attempt,
            Some(found.as_ref()),
          ),
        };
        if let Some(grid) = grid {
          if !found.swap(true, Ordering::AcqRel) {
            if let Ok(mut guard) = result.lock() {
              *guard = Some(grid_to_strings(&grid));
            }
          }
        }
      });
    };

    if let Some(pool) = get_or_create_thread_pool(parallel_restarts) {
      pool.install(run);
    } else {
      run();
    }

    return result.lock().ok().and_then(|r| r.clone());
  }

  for attempt in 1..=options.restarts {
    let grid = match (use_tsfn, progress_js, progress_tsfn.as_ref(), env.as_ref()) {
      (true, _, Some(tsfn), _) => solve_attempt_with_progress_tsfn(
        tsfn,
        &input.rows,
        &slots,
        dict.as_ref(),
        &components,
        &options,
        attempt,
        None,
      ),
      (false, Some(cb), _, Some(env_ref)) => solve_attempt_with_progress_direct(
        env_ref,
        cb,
        &input.rows,
        &slots,
        dict.as_ref(),
        &components,
        &options,
        attempt,
        None,
      ),
      _ => solve_attempt_no_progress(
        &input.rows,
        &slots,
        dict.as_ref(),
        &components,
        &options,
        attempt,
        None,
      ),
    };
    if let Some(grid) = grid {
      return Some(grid_to_strings(&grid));
    }
  }

  None
}

fn solve_attempt_with_progress_direct(
  env: &Env,
  progress: &JsFunction,
  rows: &[String],
  slots: &[Slot],
  dict: &Dict,
  components: &[Vec<usize>],
  options: &ResolveOptions,
  attempt: usize,
  abort_flag: Option<&AtomicBool>,
) -> Option<Vec<Vec<char>>> {
  let mut grid = init_grid(rows);
  let mut used_global: HashSet<String> = HashSet::new();
  let attempt_start = Instant::now();
  let mut next_log_at = if options.log_every_ms > 0 { options.log_every_ms } else { u64::MAX };

  for comp in components {
    let sub_slots = remap_slots(slots, comp);
    let dict_for_comp = if options.unique_words && !used_global.is_empty() {
      DictRef::Owned(dict.filter(&used_global))
    } else {
      DictRef::Borrowed(dict)
    };

    let emitter: Box<dyn ProgressEmitter> = Box::new(DirectEmitter {
      env,
      callback: progress,
    });
    let solved = run_attempt_dlx(
      Some(emitter),
      rows,
      &sub_slots,
      dict_for_comp.as_ref(),
      options,
      attempt,
      attempt_start,
      &mut next_log_at,
      abort_flag,
    )?;

    if options.unique_words {
      for slot in &sub_slots {
        let word: String = slot
          .cells
          .iter()
          .map(|(r, c)| solved[*r][*c])
          .collect();
        used_global.insert(word);
      }
    }

    merge_grid(&mut grid, &solved);
  }

  Some(grid)
}

fn solve_attempt_with_progress_tsfn(
  progress: &Arc<ThreadsafeFunction<String>>,
  rows: &[String],
  slots: &[Slot],
  dict: &Dict,
  components: &[Vec<usize>],
  options: &ResolveOptions,
  attempt: usize,
  abort_flag: Option<&AtomicBool>,
) -> Option<Vec<Vec<char>>> {
  let mut grid = init_grid(rows);
  let mut used_global: HashSet<String> = HashSet::new();
  let attempt_start = Instant::now();
  let mut next_log_at = if options.log_every_ms > 0 { options.log_every_ms } else { u64::MAX };

  for comp in components {
    let sub_slots = remap_slots(slots, comp);
    let dict_for_comp = if options.unique_words && !used_global.is_empty() {
      DictRef::Owned(dict.filter(&used_global))
    } else {
      DictRef::Borrowed(dict)
    };

    let emitter: Box<dyn ProgressEmitter> = Box::new(TsfnEmitter {
      callback: Arc::clone(progress),
      call_mode: ThreadsafeFunctionCallMode::NonBlocking,
      debug: options.debug_dlx,
      logged: false,
    });
    let solved = run_attempt_dlx(
      Some(emitter),
      rows,
      &sub_slots,
      dict_for_comp.as_ref(),
      options,
      attempt,
      attempt_start,
      &mut next_log_at,
      abort_flag,
    )?;

    if options.unique_words {
      for slot in &sub_slots {
        let word: String = slot
          .cells
          .iter()
          .map(|(r, c)| solved[*r][*c])
          .collect();
        used_global.insert(word);
      }
    }

    merge_grid(&mut grid, &solved);
  }

  Some(grid)
}

fn solve_attempt_no_progress(
  rows: &[String],
  slots: &[Slot],
  dict: &Dict,
  components: &[Vec<usize>],
  options: &ResolveOptions,
  attempt: usize,
  abort_flag: Option<&AtomicBool>,
) -> Option<Vec<Vec<char>>> {
  let mut grid = init_grid(rows);
  let mut used_global: HashSet<String> = HashSet::new();
  let attempt_start = Instant::now();
  let mut next_log_at = if options.log_every_ms > 0 { options.log_every_ms } else { u64::MAX };

  for comp in components {
    let sub_slots = remap_slots(slots, comp);
    let dict_for_comp = if options.unique_words && !used_global.is_empty() {
      DictRef::Owned(dict.filter(&used_global))
    } else {
      DictRef::Borrowed(dict)
    };

    let solved = if options.progress_stdout || options.fail_stdout {
      run_attempt_dlx(
        None,
        rows,
        &sub_slots,
        dict_for_comp.as_ref(),
        options,
        attempt,
        attempt_start,
        &mut next_log_at,
        abort_flag,
      )?
    } else {
      run_attempt_dlx_no_progress(
        rows,
        &sub_slots,
        dict_for_comp.as_ref(),
        options,
        attempt,
        attempt_start,
        abort_flag,
      )?
    };

    if options.unique_words {
      for slot in &sub_slots {
        let word: String = slot
          .cells
          .iter()
          .map(|(r, c)| solved[*r][*c])
          .collect();
        used_global.insert(word);
      }
    }

    merge_grid(&mut grid, &solved);
  }

  Some(grid)
}

fn resolve_options(raw: SolveOptionsInput) -> ResolveOptions {
  let restarts = raw.restarts.unwrap_or(1).max(1);
  let shuffle = raw.shuffle.unwrap_or(restarts > 1);
  let progress_stdout = raw.progress_stdout.unwrap_or(false);
  let fail_stdout = raw.fail_stdout.unwrap_or(progress_stdout);
  ResolveOptions {
    shuffle,
    lcv: raw.lcv.unwrap_or(false),
    lcv_priority_slack: raw.lcv_priority_slack.unwrap_or(0).max(0),
    restarts,
    unique_words: raw.unique_words.unwrap_or(true),
    split_components: raw.split_components.unwrap_or(true),
    max_ms: raw.max_ms,
    max_nodes: raw.max_nodes,
    parallel_restarts: raw.parallel_restarts.unwrap_or(1).max(1),
    log_every_ms: raw.log_every_ms.unwrap_or(0),
    log_every_nodes: raw.log_every_nodes.unwrap_or(0),
    label: raw.label,
    debug_dlx: raw.debug_dlx.unwrap_or(false),
    progress_stdout,
    fail_stdout,
    word_priority: raw.word_priority,
    strong_propagation: raw.strong_propagation.unwrap_or(false),
    seed: raw.seed,
    search_portfolio: raw.search_portfolio.unwrap_or(false),
    first_solution: raw.first_solution.unwrap_or(false),
    dlx_preprocess: raw.dlx_preprocess.unwrap_or(true),
    dlx_legacy_heuristic: raw.dlx_legacy_heuristic.unwrap_or(true),
    required_words: raw.required_words.unwrap_or_default(),
    stop_flag: None,
    csp_restart_order: CspRestartOrder::Original,
  }
}

enum DictRef<'a> {
  Borrowed(&'a Dict),
  Owned(Dict),
}

impl<'a> DictRef<'a> {
  fn as_ref(&self) -> &Dict {
    match self {
      DictRef::Borrowed(dict) => dict,
      DictRef::Owned(dict) => dict,
    }
  }
}

impl Dict {
  fn from_map(map: HashMap<String, Vec<String>>) -> Self {
    let mut max_len = 0usize;
    let mut parsed: Vec<(usize, Vec<String>)> = Vec::new();
    for (k, mut v) in map {
      if let Ok(len) = k.parse::<usize>() {
        if len > max_len {
          max_len = len;
        }
        v.retain(|w| !w.is_empty());
        parsed.push((len, v));
      }
    }
    let mut words: Vec<Vec<String>> = vec![Vec::new(); max_len + 1];
    let mut chars: Vec<Vec<Vec<char>>> = vec![Vec::new(); max_len + 1];
    for (len, list) in parsed {
      let mut out_words = Vec::with_capacity(list.len());
      let mut out_chars = Vec::with_capacity(list.len());
      for w in list {
        let chars_vec: Vec<char> = w.chars().collect();
        if chars_vec.len() != len {
          continue;
        }
        out_words.push(w);
        out_chars.push(chars_vec);
      }
      words[len] = out_words;
      chars[len] = out_chars;
    }
    Self {
      words,
      chars,
      max_len,
    }
  }

  fn filter(&self, used: &HashSet<String>) -> Self {
    let mut words: Vec<Vec<String>> = vec![Vec::new(); self.max_len + 1];
    let mut chars: Vec<Vec<Vec<char>>> = vec![Vec::new(); self.max_len + 1];
    for len in 0..=self.max_len {
      let list = &self.words[len];
      if list.is_empty() {
        continue;
      }
      let mut out_words = Vec::new();
      let mut out_chars = Vec::new();
      for (i, w) in list.iter().enumerate() {
        if used.contains(w) {
          continue;
        }
        out_words.push(w.clone());
        out_chars.push(self.chars[len][i].clone());
      }
      words[len] = out_words;
      chars[len] = out_chars;
    }
    Self {
      words,
      chars,
      max_len: self.max_len,
    }
  }
}

fn build_word_index(dict: &Dict) -> WordIndex {
  let mut pos_index: Vec<Vec<HashMap<char, IndexCell>>> =
    (0..=dict.max_len).map(|_| Vec::new()).collect();

  for len in 0..=dict.max_len {
    let words = &dict.chars[len];
    if words.is_empty() {
      continue;
    }
    let bit_words = (words.len() + 63) / 64;
    let mut pos_maps: Vec<HashMap<char, IndexCell>> = Vec::with_capacity(len);
    for _ in 0..len {
      pos_maps.push(HashMap::new());
    }
    for (idx, word) in words.iter().enumerate() {
      for (i, ch) in word.iter().enumerate() {
        let cell = pos_maps[i]
          .entry(*ch)
          .or_insert_with(|| IndexCell {
            bits: vec![0; bit_words],
            count: 0,
          });
        let word_idx = idx / 64;
        let bit = 1u64 << (idx % 64);
        if cell.bits[word_idx] & bit == 0 {
          cell.bits[word_idx] |= bit;
          cell.count += 1;
        }
      }
    }
    pos_index[len] = pos_maps;
  }

  WordIndex { pos_index }
}

fn count_candidates_at(len: usize, pos: usize, ch: char, index: &WordIndex) -> usize {
  if len >= index.pos_index.len() {
    return 0;
  }
  if pos >= index.pos_index[len].len() {
    return 0;
  }
  index.pos_index[len][pos]
    .get(&ch)
    .map(|cell| cell.count)
    .unwrap_or(0)
}

fn build_cross_data(
  slots: &[Slot],
) -> (
  Vec<Vec<Cross>>,
  Vec<HashSet<usize>>,
  HashSet<(usize, usize)>,
) {
  let mut crosses: Vec<Vec<Cross>> = (0..slots.len()).map(|_| Vec::new()).collect();
  let mut adjacency: Vec<HashSet<usize>> = vec![HashSet::new(); slots.len()];
  let mut cell_map: HashMap<(usize, usize), Vec<(usize, usize)>> = HashMap::new();

  for slot in slots {
    for (index, (r, c)) in slot.cells.iter().enumerate() {
      let entries = cell_map.entry((*r, *c)).or_default();
      // Repeated positions are constrained within the word's candidate domain.
      if entries.last().map(|&(id, _)| id) != Some(slot.id) {
        entries.push((slot.id, index));
      }
    }
  }

  let mut intersection_cells = HashSet::new();
  for (key, list) in cell_map.into_iter() {
    if list.len() < 2 {
      continue;
    }
    intersection_cells.insert(key);
    for i in 0..list.len() {
      for j in (i + 1)..list.len() {
        let (a_id, a_idx) = list[i];
        let (b_id, b_idx) = list[j];
        crosses[a_id].push(Cross { other: b_id, i_self: a_idx, i_other: b_idx });
        crosses[b_id].push(Cross { other: a_id, i_self: b_idx, i_other: a_idx });
        adjacency[a_id].insert(b_id);
        adjacency[b_id].insert(a_id);
      }
    }
  }

  (crosses, adjacency, intersection_cells)
}

fn build_components(slots: &[Slot], adjacency: &[HashSet<usize>]) -> Vec<Vec<usize>> {
  let mut seen = vec![false; slots.len()];
  let mut components: Vec<Vec<usize>> = Vec::new();
  for slot in slots {
    if seen[slot.id] {
      continue;
    }
    let mut stack = vec![slot.id];
    seen[slot.id] = true;
    let mut comp: Vec<usize> = Vec::new();
    while let Some(id) = stack.pop() {
      comp.push(id);
      for n in adjacency[id].iter() {
        if !seen[*n] {
          seen[*n] = true;
          stack.push(*n);
        }
      }
    }
    components.push(comp);
  }
  components
}

fn remap_slots(slots: &[Slot], ids: &[usize]) -> Vec<Slot> {
  let mut map: HashMap<usize, usize> = HashMap::new();
  for (idx, id) in ids.iter().enumerate() {
    map.insert(*id, idx);
  }
  let mut out: Vec<Slot> = Vec::new();
  for id in ids {
    let slot = &slots[*id];
    out.push(Slot {
      id: *map.get(&slot.id).unwrap_or(&slot.id),
      len: slot.len,
      cells: slot.cells.clone(),
      allowed_words: slot.allowed_words.clone(),
    });
  }
  out
}

fn normalize_grid_char(ch: char) -> char {
  if ch == '#' {
    '#'
  } else if ch.is_alphabetic() {
    ch
  } else {
    '.'
  }
}

fn init_grid(rows: &[String]) -> Vec<Vec<char>> {
  rows
    .iter()
    .map(|r| r.chars().map(normalize_grid_char).collect())
    .collect()
}

fn fixed_letter_at(grid: &[Vec<char>], r: usize, c: usize) -> Option<char> {
  grid
    .get(r)
    .and_then(|row| row.get(c))
    .copied()
    .filter(|&letter| letter != '.' && letter != '#')
}

fn repeated_cell_positions(slot: &Slot) -> Vec<(usize, usize)> {
  let mut first_positions = HashMap::new();
  let mut repeated = Vec::new();
  for (position, &cell) in slot.cells.iter().enumerate() {
    match first_positions.entry(cell) {
      Entry::Vacant(entry) => { entry.insert(position); }
      Entry::Occupied(entry) => repeated.push((*entry.get(), position)),
    }
  }
  repeated
}

fn slot_matches_grid(
  fixed_grid: &[Vec<char>],
  slot: &Slot,
  word_chars: &[char],
  repeated: &[(usize, usize)],
) -> bool {
  if slot.allowed_words.as_ref().map(|allowed| !allowed.contains(word_chars)).unwrap_or(false) {
    return false;
  }
  if repeated.iter().any(|&(first, next)| word_chars[first] != word_chars[next]) {
    return false;
  }
  for (i, &(r, c)) in slot.cells.iter().enumerate() {
    if let Some(fixed) = fixed_letter_at(fixed_grid, r, c) {
      if fixed != word_chars[i] {
        return false;
      }
    }
  }
  true
}

fn required_word_allows_slot(options: &ResolveOptions, word: &str, slot_id: usize) -> bool {
  options.required_words.get(word).map_or(true, |slots| slots.contains(&slot_id))
}

fn merge_grid(base: &mut Vec<Vec<char>>, solved: &[Vec<char>]) {
  for r in 0..solved.len() {
    for c in 0..solved[r].len() {
      let ch = solved[r][c];
      if ch != '.' && ch != '#' {
        base[r][c] = ch;
      }
    }
  }
}

fn grid_to_strings(grid: &[Vec<char>]) -> Vec<String> {
  grid.iter().map(|r| r.iter().collect()).collect()
}

const DEFAULT_REPEAT_PENALTY: i64 = 1_000_000_000;
const FIRST_SOLUTION_BACKJUMP_NODES: u64 = 2048;

fn csp_initial_domain(
  slot: &Slot,
  dict: &Dict,
  options: &ResolveOptions,
  index: &WordIndex,
  fixed_grid: &[Vec<char>],
) -> (Vec<u64>, usize) {
  let Some(words) = dict.words.get(slot.len).filter(|words| !words.is_empty()) else {
    return (Vec::new(), 0);
  };
  let blocks = (words.len() + 63) / 64;
  let repeated = repeated_cell_positions(slot);
  if slot.allowed_words.is_none()
    && options.required_words.is_empty()
    && repeated.is_empty()
    && slot.cells.len() <= slot.len
  {
    let mut bits = vec![u64::MAX; blocks];
    let tail = words.len() % 64;
    if tail != 0 {
      bits[blocks - 1] = (1u64 << tail) - 1;
    }
    for (pos, &(r, c)) in slot.cells.iter().enumerate() {
      let Some(letter) = fixed_letter_at(fixed_grid, r, c) else {
        continue;
      };
      let Some(mask) = index.pos_index[slot.len][pos].get(&letter) else {
        bits.fill(0);
        return (bits, 0);
      };
      for (selected, supported) in bits.iter_mut().zip(&mask.bits) {
        *selected &= *supported;
      }
    }
    let count = bits.iter().map(|word| word.count_ones() as usize).sum();
    return (bits, count);
  }

  let mut bits = vec![0; blocks];
  let mut count = 0;
  for (word_idx, word) in words.iter().enumerate() {
    if !required_word_allows_slot(options, word, slot.id)
      || !slot_matches_grid(fixed_grid, slot, &dict.chars[slot.len][word_idx], &repeated)
    {
      continue;
    }
    bits[word_idx / 64] |= 1u64 << (word_idx % 64);
    count += 1;
  }
  (bits, count)
}

#[derive(Clone, Copy)]
struct CspTrailEntry {
  slot: usize,
  block: usize,
  removed: u64,
}

struct CspDomainReasons {
  // Under these active assignments, the current domain contains every possible value.
  slots: Vec<u128>,
  trail: Vec<(usize, u128)>,
}

impl CspDomainReasons {
  fn add(&mut self, slot: usize, cause: u128) {
    let previous = self.slots[slot];
    let combined = previous | cause;
    if combined != previous {
      self.trail.push((slot, previous));
      self.slots[slot] = combined;
    }
  }

  fn undo_to(&mut self, mark: usize) {
    while self.trail.len() > mark {
      let (slot, previous) = self.trail.pop().unwrap();
      self.slots[slot] = previous;
    }
  }
}

enum CspSearchOutcome {
  Stop,
  Backtrack,
  Conflict(u128),
}

struct CspDomain {
  blocks: Vec<u64>,
  nonempty: Vec<u64>,
  nonempty_count: usize,
}

impl CspDomain {
  fn new(blocks: Vec<u64>) -> Self {
    let mut nonempty = vec![0; (blocks.len() + 63) / 64];
    let mut nonempty_count = 0;
    for (block, &bits) in blocks.iter().enumerate() {
      if bits != 0 {
        nonempty[block / 64] |= 1 << (block % 64);
        nonempty_count += 1;
      }
    }
    Self { blocks, nonempty, nonempty_count }
  }

  fn is_sparse(&self) -> bool {
    self.nonempty_count < self.blocks.len() / 2
  }

  fn word_indices(&self) -> impl Iterator<Item = usize> + '_ {
    csp_word_indices(&self.nonempty).flat_map(move |block| {
      set_bit_positions(self.blocks[block]).map(move |bit| block * 64 + bit)
    })
  }

  fn apply_removal(&mut self, block: usize, removed: u64) {
    self.blocks[block] &= !removed;
    if self.blocks[block] == 0 {
      self.nonempty[block / 64] &= !(1 << (block % 64));
      self.nonempty_count -= 1;
    }
  }

  fn undo_removal(&mut self, block: usize, removed: u64) {
    if self.blocks[block] == 0 {
      self.nonempty[block / 64] |= 1 << (block % 64);
      self.nonempty_count += 1;
    }
    self.blocks[block] |= removed;
  }

  fn remove_words(
    &mut self,
    slot: usize,
    count: &mut usize,
    trail: &mut Vec<CspTrailEntry>,
    indices: &[usize],
  ) {
    for &word_idx in indices {
      let block = word_idx / 64;
      let bit = 1u64 << (word_idx % 64);
      if self.blocks[block] & bit != 0 {
        self.apply_removal(block, bit);
        *count -= 1;
        trail.push(CspTrailEntry { slot, block, removed: bit });
      }
    }
  }

  fn intersect(
    &mut self,
    slot: usize,
    count: &mut usize,
    trail: &mut Vec<CspTrailEntry>,
    allowed: Option<&[u64]>,
  ) {
    let allowed = allowed.unwrap_or(&[]);
    let mut removed_count = 0;
    let mut filter_block = |domain: &mut Self, block: usize| {
      let removed = domain.blocks[block] & !allowed.get(block).copied().unwrap_or(0);
      if removed != 0 {
        domain.apply_removal(block, removed);
        removed_count += removed.count_ones() as usize;
        trail.push(CspTrailEntry { slot, block, removed });
      }
    };
    if self.is_sparse() {
      for chunk in 0..self.nonempty.len() {
        // Copy the live mask so pruning can update the summary in place.
        for bit in set_bit_positions(self.nonempty[chunk]) {
          filter_block(self, chunk * 64 + bit);
        }
      }
    } else {
      for block in 0..self.blocks.len() {
        filter_block(self, block);
      }
    }
    *count -= removed_count;
  }

  fn intersection_count(&self, mask: &[u64]) -> usize {
    if self.is_sparse() {
      csp_word_indices(&self.nonempty)
        .filter_map(|block| mask.get(block).map(|allow| self.blocks[block] & allow))
        .map(|bits| bits.count_ones() as usize)
        .sum()
    } else {
      bitset_intersection_count(&self.blocks, mask)
    }
  }

  fn has_intersection(&self, mask: &[u64]) -> bool {
    if self.is_sparse() {
      csp_word_indices(&self.nonempty)
        .any(|block| mask.get(block).is_some_and(|allow| self.blocks[block] & allow != 0))
    } else {
      self.blocks.iter().zip(mask).any(|(bits, allow)| bits & allow != 0)
    }
  }

  fn union_support(&self, allowed: &mut [u64], cell: &IndexCell) {
    // An already empty domain block cannot be restored by this propagation pass.
    if self.is_sparse() {
      for block in csp_word_indices(&self.nonempty) {
        allowed[block] |= cell.bits[block];
      }
    } else {
      for (out, bits) in allowed.iter_mut().zip(&cell.bits) {
        *out |= *bits;
      }
    }
  }
}

enum CspWordGroup {
  Single(usize),
  Multiple(Vec<usize>),
}

impl CspWordGroup {
  fn push(&mut self, index: usize) {
    match self {
      Self::Single(first) => *self = Self::Multiple(vec![*first, index]),
      Self::Multiple(indices) => indices.push(index),
    }
  }

  fn indices(&self) -> &[usize] {
    match self {
      Self::Single(index) => std::slice::from_ref(index),
      Self::Multiple(indices) => indices,
    }
  }
}

struct CspPropagationQueue {
  entries: Vec<(usize, Option<Cross>)>,
  pending: Vec<Option<usize>>,
}

impl CspPropagationQueue {
  fn clear(&mut self) {
    self.entries.clear();
    self.pending.fill(None);
  }

  fn enqueue(&mut self, slot: usize, skip_reverse: Option<Cross>) {
    if let Some(index) = self.pending[slot] {
      let saved = &mut self.entries[index].1;
      if *saved != skip_reverse {
        *saved = None;
      }
    } else {
      self.pending[slot] = Some(self.entries.len());
      self.entries.push((slot, skip_reverse));
    }
  }

  fn take(&mut self, index: usize) -> (usize, Option<Cross>) {
    let (slot, skip_reverse) = self.entries[index];
    self.pending[slot] = None;
    (slot, skip_reverse)
  }
}

type CrossingMasks<'a> = Box<[(Option<&'a IndexCell>, &'a IndexCell)]>;

fn collect_crossing_masks<'a>(
  index: &'a WordIndex,
  slots: &[Slot],
  crosses: &[Vec<Cross>],
) -> Vec<Vec<CrossingMasks<'a>>> {
  let position_index = |slot: usize, position: usize| {
    index.pos_index.get(slots[slot].len).and_then(|positions| positions.get(position))
  };
  crosses.iter().enumerate().map(|(slot, arcs)| {
    arcs.iter().map(|cross| {
      let source_masks = position_index(slot, cross.i_self);
      position_index(cross.other, cross.i_other).into_iter().flatten()
        .map(|(letter, target)| (source_masks.and_then(|source| source.get(letter)), target))
        .collect()
    }).collect()
  }).collect()
}

struct CspSearch<'a> {
  slots: &'a [Slot],
  dict: &'a Dict,
  options: &'a ResolveOptions,
  crosses: Vec<Vec<Cross>>,
  adjacency: Vec<HashSet<usize>>,
  index: &'a WordIndex,
  crossing_masks: Vec<Vec<CrossingMasks<'a>>>,
  domains: Vec<CspDomain>,
  domain_counts: Vec<usize>,
  assigned: Vec<Option<usize>>,
  assigned_count: usize,
  trail: Vec<CspTrailEntry>,
  domain_reasons: Option<CspDomainReasons>,
  backjump_after_nodes: Option<u64>,
  propagation_queue: CspPropagationQueue,
  propagation_mask: Vec<u64>,
  weighted_degree: Vec<u32>,
  slot_ids_by_len: HashMap<usize, Vec<usize>>,
  word_gid_by_len: Vec<Vec<usize>>,
  word_groups: Vec<CspWordGroup>,
  max_group_size_by_len: Vec<usize>,
  priority_by_len: Vec<Vec<i64>>,
  used_gid_count: Vec<u32>,
  required_gids: Vec<(usize, usize)>,
  current_score: i64,
  best_score: i64,
  best_assignment: Option<Vec<usize>>,
  repeat_penalty: i64,
  score_bound_is_safe: bool,
  root_score_bound: Option<i64>,
  rng: Rng,
}

impl<'a> CspSearch<'a> {
  fn new(
    slots: &'a [Slot],
    dict: &'a Dict,
    options: &'a ResolveOptions,
    crosses: Vec<Vec<Cross>>,
    adjacency: Vec<HashSet<usize>>,
    index: &'a WordIndex,
    fixed_grid: &[Vec<char>],
    seed: u64,
  ) -> Self {
    let mut slot_ids_by_len: HashMap<usize, Vec<usize>> = HashMap::new();
    let mut domains: Vec<CspDomain> = Vec::with_capacity(slots.len());
    let mut domain_counts: Vec<usize> = Vec::with_capacity(slots.len());

    for slot in slots {
      slot_ids_by_len.entry(slot.len).or_default().push(slot.id);
      let (bits, count) = csp_initial_domain(slot, dict, options, index, fixed_grid);
      domains.push(CspDomain::new(bits));
      domain_counts.push(count);
    }

    let mut word_gid_by_len: Vec<Vec<usize>> = vec![Vec::new(); dict.max_len + 1];
    let word_count = dict.words.iter().map(Vec::len).sum();
    let mut word_groups: Vec<CspWordGroup> = Vec::with_capacity(word_count);
    let mut max_group_size_by_len = vec![0; dict.max_len + 1];
    let mut gid_by_word: HashMap<&str, usize> = HashMap::with_capacity(word_count);

    for len in 0..=dict.max_len {
      let words = &dict.words[len];
      if words.is_empty() {
        continue;
      }
      let mut gids: Vec<usize> = Vec::with_capacity(words.len());
      let mut max_group_size = 1;
      for (idx, word) in words.iter().enumerate() {
        let gid = match gid_by_word.entry(word) {
          Entry::Occupied(entry) => {
            let gid = *entry.get();
            let group = &mut word_groups[gid];
            group.push(idx);
            max_group_size = max_group_size.max(group.indices().len());
            gid
          }
          Entry::Vacant(entry) => {
            let gid = word_groups.len();
            word_groups.push(CspWordGroup::Single(idx));
            entry.insert(gid);
            gid
          }
        };
        gids.push(gid);
      }
      word_gid_by_len[len] = gids;
      max_group_size_by_len[len] = max_group_size;
    }

    let mut priority_by_len: Vec<Vec<i64>> = vec![Vec::new(); dict.max_len + 1];
    for len in 0..=dict.max_len {
      if dict.words[len].is_empty() {
        continue;
      }
      let mut priorities = Vec::with_capacity(dict.words[len].len());
      for word in &dict.words[len] {
        priorities.push(word_priority(options, word));
      }
      priority_by_len[len] = priorities;
    }

    // The additive score bound requires that no intermediate score can saturate.
    let max_abs_priority = priority_by_len.iter().flatten()
      .map(|priority| priority.unsigned_abs() as u128)
      .max()
      .unwrap_or(0);
    let slot_count = slots.len() as u128;
    let max_word_uses = if options.unique_words { 1 } else { slot_count };
    let max_abs_delta = max_abs_priority + max_word_uses * DEFAULT_REPEAT_PENALTY as u128;
    let score_bound_is_safe = slot_count.saturating_mul(max_abs_delta) <= i64::MAX as u128;

    let weighted_degree = if options.strong_propagation { adjacency.iter().map(|neighbors| neighbors.len().max(1) as u32).collect() } else { vec![1; slots.len()] };
    let required_gids = options.required_words.keys().filter_map(|word| {
      gid_by_word.get(word.as_str()).map(|&gid| (gid, word.chars().count()))
    }).collect();
    let used_gid_count = vec![0; word_groups.len()];
    Self {
      slots,
      dict,
      options,
      crossing_masks: collect_crossing_masks(index, slots, &crosses),
      crosses,
      adjacency,
      index,
      domains,
      domain_counts,
      assigned: vec![None; slots.len()],
      assigned_count: 0,
      trail: Vec::new(),
      domain_reasons: None,
      backjump_after_nodes: None,
      propagation_queue: CspPropagationQueue {
        entries: Vec::new(),
        pending: vec![None; slots.len()],
      },
      propagation_mask: Vec::new(),
      weighted_degree,
      slot_ids_by_len,
      word_gid_by_len,
      word_groups,
      max_group_size_by_len,
      priority_by_len,
      used_gid_count,
      required_gids,
      current_score: 0,
      best_score: i64::MAX,
      best_assignment: None,
      repeat_penalty: DEFAULT_REPEAT_PENALTY,
      score_bound_is_safe,
      root_score_bound: None,
      rng: Rng::new(seed),
    }
  }

  fn domain_has_word(&self, slot: usize, word_idx: usize) -> bool {
    self.domains.get(slot).is_some_and(|domain| bit_is_set(&domain.blocks, word_idx))
  }

  fn undo_to(&mut self, mark: usize) {
    while self.trail.len() > mark {
      if let Some(change) = self.trail.pop() {
        self.domains[change.slot].undo_removal(change.block, change.removed);
        self.domain_counts[change.slot] =
          self.domain_counts[change.slot].saturating_add(change.removed.count_ones() as usize);
      }
    }
  }

  fn count_group_in_domain(&self, slot: usize, indices: &[usize]) -> usize {
    indices
      .iter()
      .filter(|&&idx| self.domain_has_word(slot, idx))
      .count()
  }

  fn count_domain_after_cross(&self, slot: usize, pos: usize, ch: char) -> usize {
    let len = self.slots[slot].len;
    let allowed = self
      .index
      .pos_index
      .get(len)
      .and_then(|positions| positions.get(pos))
      .and_then(|by_char| by_char.get(&ch));
    match allowed {
      Some(index_cell) => self.domains[slot].intersection_count(&index_cell.bits),
      None => 0,
    }
  }

  fn set_forward_fail(&mut self, state: &mut SearchState, slot_id: usize) {
    state.reject_forward += 1;
    let slot = self
      .slots
      .get(slot_id)
      .map(slot_to_fail)
      .unwrap_or(FailSlot {
        id: slot_id,
        r: 0,
        c: 0,
        len: 0,
        dir: "right".to_string(),
      });
    state.last_fail = Some(FailInfo {
      reason: "forward-check",
      slot: Some(slot),
      column: None,
      limit: None,
    });
  }

  fn apply_forward(&mut self, picked_slot: usize, word_idx: usize, state: &mut SearchState) -> bool {
    let slot_len = self.slots[picked_slot].len;
    let word_chars = match self
      .dict
      .chars
      .get(slot_len)
      .and_then(|words| words.get(word_idx))
    {
      Some(chars) => chars,
      None => {
        self.set_forward_fail(state, picked_slot);
        return false;
      }
    };

    let cause = if self.domain_reasons.is_some() { 1u128 << picked_slot } else { 0 };
    for &cross in &self.crosses[picked_slot] {
      let other = cross.other;
      if self.assigned[other].is_some() {
        continue;
      }
      let needed = word_chars[cross.i_self];
      let allowed_bits = self
        .index
        .pos_index
        .get(self.slots[other].len)
        .and_then(|positions| positions.get(cross.i_other))
        .and_then(|by_char| by_char.get(&needed))
        .map(|cell| cell.bits.as_slice());
      let before = self.domain_counts[other];
      self.domains[other].intersect(
        other,
        &mut self.domain_counts[other],
        &mut self.trail,
        allowed_bits,
      );
      if self.domain_counts[other] != before {
        if let Some(reasons) = self.domain_reasons.as_mut() {
          reasons.add(other, cause);
        }
      }
      if self.domain_counts[other] == 0 {
        self.weighted_degree[picked_slot] = self.weighted_degree[picked_slot].saturating_add(1);
        self.weighted_degree[other] = self.weighted_degree[other].saturating_add(1);
        self.set_forward_fail(state, other);
        return false;
      }
    }

    let gid = self.word_gid_by_len[slot_len][word_idx];
    if self.options.unique_words || self.options.required_words.contains_key(&self.dict.words[slot_len][word_idx]) {
      let gid_indices = self.word_groups[gid].indices();
      for &slot_id in &self.slot_ids_by_len[&slot_len] {
        if slot_id == picked_slot || self.assigned[slot_id].is_some() {
          continue;
        }
        let before = self.domain_counts[slot_id];
        self.domains[slot_id].remove_words(
          slot_id,
          &mut self.domain_counts[slot_id],
          &mut self.trail,
          gid_indices,
        );
        if self.domain_counts[slot_id] != before {
          if let Some(reasons) = self.domain_reasons.as_mut() {
            reasons.add(slot_id, cause);
          }
        }
        if self.domain_counts[slot_id] == 0 {
          self.weighted_degree[picked_slot] = self.weighted_degree[picked_slot].saturating_add(1);
          self.weighted_degree[slot_id] = self.weighted_degree[slot_id].saturating_add(1);
          self.set_forward_fail(state, slot_id);
          return false;
        }
      }
    }

    true
  }

  fn choose_variable(&self) -> Option<usize> {
    let mut best_slot: Option<usize> = None;
    let mut best_count: usize = usize::MAX;
    let mut best_degree: usize = 0;
    let mut best_weight: u32 = 0;

    for slot in self.slots {
      let slot_id = slot.id;
      if self.assigned[slot_id].is_some() {
        continue;
      }
      let count = self.domain_counts[slot_id];
      let degree = self
        .adjacency
        .get(slot_id)
        .map(|neighbors| {
          neighbors
            .iter()
            .filter(|&&n| self.assigned.get(n).and_then(|v| *v).is_none())
            .count()
        })
        .unwrap_or(0);
      let weight = *self.weighted_degree.get(slot_id).unwrap_or(&0);
      let (smaller, equal) = if self.options.strong_propagation {
        let left = (count as u128) * (best_weight.max(1) as u128);
        let right = (best_count as u128) * (weight.max(1) as u128);
        (left < right, left == right)
      } else { (count < best_count, count == best_count) };
      let replace = best_slot.is_none()
        || smaller
        || (equal
          && (degree > best_degree
            || (degree == best_degree
              && (weight > best_weight
                || (weight == best_weight && best_slot.is_some_and(|current| {
                  if self.options.csp_restart_order == CspRestartOrder::ReverseTies {
                    slot_id > current
                  } else {
                    slot_id < current
                  }
                }))))));
      if replace {
        best_slot = Some(slot_id);
        best_count = count;
        best_degree = degree;
        best_weight = weight;
      }
    }

    best_slot
  }

  fn maintain_consistency(
    &mut self,
    state: &mut SearchState,
    abort_flag: Option<&AtomicBool>,
    trail_mark: Option<usize>,
  ) -> bool {
    self.propagation_queue.clear();
    let seed = |slot_id: usize| {
      if self.assigned[slot_id].is_none() {
        self.propagation_queue.enqueue(slot_id, None);
      }
    };
    if let Some(mark) = trail_mark {
      self.trail[mark..].iter().map(|entry| entry.slot).for_each(seed);
    } else {
      (0..self.slots.len()).for_each(seed);
    }
    let mut cursor = 0;
    while cursor < self.propagation_queue.entries.len() {
      if should_abort(state, self.options, abort_flag) {
        return true;
      }
      let (source, skip_reverse) = self.propagation_queue.take(cursor);
      cursor += 1;
      if self.domain_counts[source] == 0 {
        self.set_forward_fail(state, source);
        return false;
      }
      let source_len = self.slots[source].len;
      let cause = self.domain_reasons.as_ref().map_or(0, |reasons| reasons.slots[source]);
      let mut singleton_word = None;
      if self.options.unique_words && self.domain_counts[source] == 1 {
        let only_word = self.domains[source].word_indices().next().unwrap();
        singleton_word = Some(only_word);
        let gid = self.word_gid_by_len[source_len][only_word];
        let duplicates = self.word_groups[gid].indices();
        for &other in &self.slot_ids_by_len[&source_len] {
          if other == source || self.assigned[other].is_some() {
            continue;
          }
          let before = self.domain_counts[other];
          self.domains[other].remove_words(
            other,
            &mut self.domain_counts[other],
            &mut self.trail,
            duplicates,
          );
          if self.domain_counts[other] != before {
            if let Some(reasons) = self.domain_reasons.as_mut() {
              reasons.add(other, cause);
            }
          }
          if self.domain_counts[other] == 0 {
            self.weighted_degree[source] = self.weighted_degree[source].saturating_add(1);
            self.weighted_degree[other] = self.weighted_degree[other].saturating_add(1);
            self.set_forward_fail(state, other);
            return false;
          }
          if self.domain_counts[other] != before {
            self.propagation_queue.enqueue(other, None);
          }
        }
      }
      for (&cross, masks) in self.crosses[source].iter().zip(&self.crossing_masks[source]) {
        // Removed words had no support on this crossing, so they could not support its reverse.
        if skip_reverse == Some(cross) {
          continue;
        }
        let other = cross.other;
        if self.assigned[other].is_some() {
          continue;
        }
        if self.domain_counts[other] == 0 {
          self.set_forward_fail(state, other);
          return false;
        }
        let target_domain = &self.domains[other];
        let target_len = self.slots[other].len;
        let target_index = &self.index.pos_index[target_len][cross.i_other];
        let source_domain = &self.domains[source];
        let source_index = &self.index.pos_index[source_len][cross.i_self];
        // For a small domain, inspect the few remaining words instead of every letter mask.
        const SPARSE_SUPPORT_MAX: usize = 8;
        let source_count = self.domain_counts[source];
        let target_count = self.domain_counts[other];
        let excluded_source_words = self.dict.words[source_len].len() - source_count;
        let before = target_count;
        if source_count == 1 {
          let word = *singleton_word.get_or_insert_with(|| source_domain.word_indices().next().unwrap());
          let letter = self.dict.chars[source_len][word][cross.i_self];
          // A forced word already has an exact dictionary mask.
          let allowed = target_index.get(&letter).map(|cell| cell.bits.as_slice());
          self.domains[other].intersect(
            other,
            &mut self.domain_counts[other],
            &mut self.trail,
            allowed,
          );
        } else if target_count <= SPARSE_SUPPORT_MAX && target_count < source_count {
          let mut unsupported = [0; SPARSE_SUPPORT_MAX];
          let mut unsupported_count = 0;
          let mut checked = [('\0', false); SPARSE_SUPPORT_MAX];
          let mut checked_count = 0;
          for word in target_domain.word_indices() {
            let letter = self.dict.chars[target_len][word][cross.i_other];
            let supported = if let Some((_, known)) = checked[..checked_count]
              .iter()
              .find(|(seen, _)| *seen == letter)
            {
              *known
            } else {
              let supported = source_index
                .get(&letter)
                .is_some_and(|support| {
                  support.count > excluded_source_words || source_domain.has_intersection(&support.bits)
                });
              checked[checked_count] = (letter, supported);
              checked_count += 1;
              supported
            };
            if !supported {
              unsupported[unsupported_count] = word;
              unsupported_count += 1;
            }
          }
          // Removing a handful of words avoids constructing a dictionary-sized mask.
          self.domains[other].remove_words(
            other,
            &mut self.domain_counts[other],
            &mut self.trail,
            &unsupported[..unsupported_count],
          );
        } else {
          self.propagation_mask.resize(target_domain.blocks.len(), 0);
          self.propagation_mask.fill(0);
          if source_count <= SPARSE_SUPPORT_MAX {
            let mut seen = ['\0'; SPARSE_SUPPORT_MAX];
            let mut seen_count = 0;
            for word in source_domain.word_indices() {
              let letter = self.dict.chars[source_len][word][cross.i_self];
              if seen[..seen_count].contains(&letter) {
                continue;
              }
              seen[seen_count] = letter;
              seen_count += 1;
              if let Some(target) = target_index.get(&letter) {
                target_domain.union_support(&mut self.propagation_mask, target);
              }
            }
          } else if excluded_source_words <= source_count / 2 {
            // On a wide source domain, collect the unsupported letter masks.
            let mut found_unsupported = false;
            for &(support, target) in masks.iter() {
              let supported = support.is_some_and(|support| {
                // A letter with more occurrences than exclusions must still be present.
                support.count > excluded_source_words || source_domain.has_intersection(&support.bits)
              });
              if !supported {
                found_unsupported = true;
                target_domain.union_support(&mut self.propagation_mask, target);
              }
            }
            if !found_unsupported {
              continue;
            }
            for bits in &mut self.propagation_mask {
              *bits = !*bits;
            }
          } else {
            for &(support, target) in masks.iter() {
              if support.is_some_and(|cell| source_domain.has_intersection(&cell.bits)) {
                target_domain.union_support(&mut self.propagation_mask, target);
              }
            }
          }
          self.domains[other].intersect(
            other,
            &mut self.domain_counts[other],
            &mut self.trail,
            Some(&self.propagation_mask),
          );
        }
        if self.domain_counts[other] != before {
          if let Some(reasons) = self.domain_reasons.as_mut() {
            reasons.add(other, cause);
          }
        }
        if self.domain_counts[other] == 0 {
          self.weighted_degree[source] = self.weighted_degree[source].saturating_add(1);
          self.weighted_degree[other] = self.weighted_degree[other].saturating_add(1);
          self.set_forward_fail(state, other);
          return false;
        }
        if self.domain_counts[other] != before {
          self.propagation_queue.enqueue(other, Some(Cross {
            other: source,
            i_self: cross.i_other,
            i_other: cross.i_self,
          }));
        }
      }
    }
    true
  }

  fn lcv_support(
    &self,
    slot_id: usize,
    word_idx: usize,
    supports: &mut [(Cross, HashMap<char, usize>)],
    uniqueness_checks: &[usize],
  ) -> Option<i32> {
    let slot_len = self.slots[slot_id].len;
    let gid = self.word_gid_by_len[slot_len][word_idx];
    let word_chars = self.dict.chars.get(slot_len)?.get(word_idx)?;
    let group = self.word_groups[gid].indices();
    let mut support: i32 = 0;

    for (cross, by_letter) in supports {
      let other = cross.other;
      let needed = word_chars[cross.i_self];
      let mut after = *by_letter.entry(needed).or_insert_with(|| {
        self.count_domain_after_cross(other, cross.i_other, needed)
      });
      if self.options.unique_words
        && self.slots[other].len == slot_len
        && word_chars[cross.i_other] == needed
      {
        // Every index in the group represents the same spelling.
        after = after.saturating_sub(self.count_group_in_domain(other, group));
      }
      if after == 0 {
        return None;
      }
      support = support.saturating_add(after as i32);
    }

    for &other in uniqueness_checks {
      let count = self.domain_counts[other];
      if count <= group.len() && self.count_group_in_domain(other, group) == count {
        return None;
      }
    }

    Some(support)
  }

  fn order_candidates(&mut self, slot_id: usize) -> Vec<usize> {
    let len = self.slots[slot_id].len;
    let mut candidates: Vec<usize> = Vec::with_capacity(self.domain_counts[slot_id]);
    candidates.extend(self.domains[slot_id].word_indices());

    if self.options.unique_words {
      candidates.retain(|idx| {
        let gid = self.word_gid_by_len[len][*idx];
        self.used_gid_count[gid] == 0
      });
    }

    if candidates.len() < 2 {
      return candidates;
    }

    if self.options.lcv {
      let mut supports: Vec<_> = self.crosses[slot_id]
        .iter()
        .copied()
        .filter(|cross| self.assigned[cross.other].is_none())
        .map(|cross| (cross, HashMap::new()))
        .collect();
      let uniqueness_checks: Vec<_> = if self.options.unique_words {
        self.slot_ids_by_len[&len]
          .iter()
          .copied()
          .filter(|&other| {
            other != slot_id
              && self.assigned[other].is_none()
              && self.domain_counts[other] <= self.max_group_size_by_len[len]
          })
          .collect()
      } else {
        Vec::new()
      };
      let mut scored: Vec<(i32, i64, u32, usize)> = Vec::with_capacity(candidates.len());
      for (i, idx) in candidates.iter().copied().enumerate() {
        let support = self.lcv_support(slot_id, idx, &mut supports, &uniqueness_checks).unwrap_or(-1);
        let priority = self.priority_by_len[len][idx];
        let tie = if self.options.shuffle {
          self.rng.next_u32()
        } else {
          i as u32
        };
        scored.push((support, priority, tie, idx));
      }
      // On a restart after a cutoff, favor candidates that leave crossing
      // slots more choices. The search still compares complete fills by cost.
      let slack = if self.options.csp_restart_order == CspRestartOrder::SupportFirst {
        0
      } else {
        self.options.lcv_priority_slack
      };
      sort_scored_candidates(&mut scored, slack);
      return scored.into_iter().map(|s| s.3).collect();
    }

    if self.options.word_priority.is_some() {
      let mut scored: Vec<(i64, u32, usize)> = Vec::with_capacity(candidates.len());
      for (i, idx) in candidates.iter().copied().enumerate() {
        let priority = self.priority_by_len[len][idx];
        let tie = if self.options.shuffle {
          self.rng.next_u32()
        } else if self.options.csp_restart_order == CspRestartOrder::ReverseTies {
          u32::MAX - i as u32
        } else {
          i as u32
        };
        scored.push((priority, tie, idx));
      }
      scored.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
      return scored.into_iter().map(|s| s.2).collect();
    }

    if self.options.shuffle {
      self.rng.shuffle(&mut candidates);
    } else if self.options.csp_restart_order == CspRestartOrder::ReverseTies {
      candidates.reverse();
    }
    candidates
  }

  fn optimistic_lower_bound(&self) -> Option<i64> {
    let mut bound: i64 = 0;
    for slot in self.slots {
      let slot_id = slot.id;
      if self.assigned[slot_id].is_some() {
        continue;
      }
      if self.domain_counts[slot_id] == 0 {
        return None;
      }
      let mut min_priority = i64::MAX;
      let priorities = &self.priority_by_len[slot.len];
      for index in self.domains[slot_id].word_indices() {
        min_priority = min_priority.min(priorities[index]);
      }
      // Assignments are scored after increasing the use count, so each slot
      // pays at least one repeat penalty even when the word is unused.
      bound += min_priority + self.repeat_penalty;
    }
    Some(bound)
  }

  fn score_delta(&self, len: usize, word_idx: usize) -> i64 {
    let gid = self.word_gid_by_len[len][word_idx];
    let used = self.used_gid_count[gid] as i64;
    self.priority_by_len[len][word_idx].saturating_add(used.saturating_mul(self.repeat_penalty))
  }

  fn current_assignment(&self) -> Option<Vec<usize>> {
    self.assigned.iter().copied().collect()
  }

  fn required_candidates(&self) -> Option<Vec<(usize, usize)>> {
    if self.required_gids.len() != self.options.required_words.len() {
      return Some(Vec::new());
    }
    let mut best: Option<Vec<(usize, usize)>> = None;
    for &(gid, len) in &self.required_gids {
      if self.used_gid_count[gid] != 0 {
        continue;
      }
      let mut candidates = Vec::new();
      for &slot in self.slot_ids_by_len.get(&len).into_iter().flatten() {
        if self.assigned[slot].is_some() {
          continue;
        }
        for &index in self.word_groups[gid].indices() {
          if self.domain_has_word(slot, index) {
            candidates.push((slot, index));
          }
        }
      }
      if candidates.is_empty() {
        return Some(candidates);
      }
      if best.as_ref().map_or(true, |current| candidates.len() < current.len()) {
        best = Some(candidates);
      }
    }
    best
  }

  fn update_best_if_complete(&mut self) {
    if self.assigned_count != self.slots.len() {
      return;
    }
    if self.current_score >= self.best_score {
      return;
    }
    if let Some(assign) = self.current_assignment() {
      self.best_score = self.current_score;
      self.best_assignment = Some(assign);
    }
  }

  fn search(
    &mut self,
    state: &mut SearchState,
    progress_ctx: &mut ProgressCtx<'_>,
    abort_flag: Option<&AtomicBool>,
  ) -> CspSearchOutcome {
    if should_abort(state, self.options, abort_flag) {
      return CspSearchOutcome::Stop;
    }

    if self.domain_reasons.is_none()
      && self.backjump_after_nodes.is_some_and(|limit| state.nodes >= limit)
      && self.assigned_count < self.slots.len()
    {
      // Earlier domain filtering did not track reasons. Every current domain is
      // sound under the conjunction of all assignments above this subtree.
      let ancestors = self.assigned.iter().enumerate()
        .filter(|(_, word)| word.is_some())
        .fold(0u128, |mask, (slot, _)| mask | (1u128 << slot));
      self.domain_reasons = Some(CspDomainReasons {
        slots: vec![ancestors; self.slots.len()],
        trail: Vec::new(),
      });
      let outcome = self.search(state, progress_ctx, abort_flag);
      self.domain_reasons = None;
      // The parents of this subtree never recorded reasons or their trail marks.
      return match outcome {
        CspSearchOutcome::Conflict(_) => CspSearchOutcome::Backtrack,
        other => other,
      };
    }

    if self.assigned_count == self.slots.len() {
      if self.required_candidates().is_some() {
        return CspSearchOutcome::Backtrack;
      }
      // The remainder of this attempt may prune by score, so it cannot prove unsatisfiability.
      self.domain_reasons = None;
      self.update_best_if_complete();
      return if self.options.first_solution
        || self.root_score_bound.is_some_and(|bound| self.best_score <= bound) {
        CspSearchOutcome::Stop
      } else {
        CspSearchOutcome::Backtrack
      };
    }

    if self.best_assignment.is_some() && self.score_bound_is_safe {
      match self.optimistic_lower_bound() {
        Some(lower_bound) => {
          if self.current_score.saturating_add(lower_bound) >= self.best_score {
            return CspSearchOutcome::Backtrack;
          }
        }
        None => {
          return CspSearchOutcome::Backtrack;
        }
      }
    }

    let (candidates, chosen_slot) = if let Some(required) = self.required_candidates() {
      (required, None)
    } else {
      let Some(slot) = self.choose_variable() else { return CspSearchOutcome::Backtrack; };
      (self.order_candidates(slot).into_iter().map(|word| (slot, word)).collect(), Some(slot))
    };
    let mut exhausted_reason = chosen_slot
      .filter(|&slot| candidates.len() == self.domain_counts[slot])
      .and_then(|slot| self.domain_reasons.as_ref().map(|reasons| reasons.slots[slot]));
    if candidates.is_empty() {
      state.zero_pick += 1;
      if let Some(slot) = chosen_slot {
        self.weighted_degree[slot] = self.weighted_degree[slot].saturating_add(1);
      }
      state.last_fail = Some(FailInfo {
        reason: "zero-pick",
        slot: chosen_slot.and_then(|slot| self.slots.get(slot)).map(slot_to_fail),
        column: None,
        limit: None,
      });
      return exhausted_reason.map_or(CspSearchOutcome::Backtrack, CspSearchOutcome::Conflict);
    }

    for (slot_id, word_idx) in candidates {
      if should_abort(state, self.options, abort_flag) {
        return CspSearchOutcome::Stop;
      }
      state.nodes += 1;
      let len = self.slots[slot_id].len;
      let word = &self.dict.words[len][word_idx];
      let degree = self
        .adjacency
        .get(slot_id)
        .map(|neighbors| neighbors.len())
        .unwrap_or(0);
      let pick = ProgressLastPickRef {
        id: slot_id,
        len,
        degree,
        candidates: self.domain_counts[slot_id] as i32,
        pattern: word,
      };
      maybe_report(
        state,
        progress_ctx,
        self.assigned_count + 1,
        self.slots.len(),
        false,
        Some(pick),
      );

      let gid = self.word_gid_by_len[len][word_idx];
      let prev_used = self.used_gid_count[gid];
      self.assigned[slot_id] = Some(word_idx);
      self.assigned_count += 1;
      self.used_gid_count[gid] = prev_used + 1;
      let prev_score = self.current_score;
      self.current_score = self.current_score.saturating_add(self.score_delta(len, word_idx));

      let mark = self.trail.len();
      let reasons_mark = self.domain_reasons.as_ref().map_or(0, |reasons| reasons.trail.len());
      let mut ok = self.apply_forward(slot_id, word_idx, state);
      if ok && self.options.strong_propagation {
        ok = self.maintain_consistency(state, abort_flag, Some(mark));
      }
      let outcome = if ok {
        self.search(state, progress_ctx, abort_flag)
      } else if state.aborted {
        CspSearchOutcome::Stop
      } else {
        let failed_slot = state.last_fail.as_ref().and_then(|failure| failure.slot.as_ref())
          .map(|slot| slot.id);
        match (self.domain_reasons.as_ref(), failed_slot) {
          (Some(reasons), Some(slot)) if self.domain_counts.get(slot) == Some(&0) => {
            CspSearchOutcome::Conflict(reasons.slots[slot])
          }
          _ => CspSearchOutcome::Backtrack,
        }
      };

      self.undo_to(mark);
      if let Some(reasons) = self.domain_reasons.as_mut() {
        reasons.undo_to(reasons_mark);
      }
      self.current_score = prev_score;
      self.used_gid_count[gid] = prev_used;
      self.assigned[slot_id] = None;
      self.assigned_count = self.assigned_count.saturating_sub(1);

      match outcome {
        CspSearchOutcome::Stop => return CspSearchOutcome::Stop,
        CspSearchOutcome::Backtrack => exhausted_reason = None,
        CspSearchOutcome::Conflict(reason) => {
          let decision = 1u128 << slot_id;
          if reason & decision == 0 {
            return CspSearchOutcome::Conflict(reason);
          }
          if let Some(exhausted) = exhausted_reason.as_mut() {
            *exhausted |= reason & !decision;
          }
        }
      }
    }

    state.backtracks += 1;
    if let Some(slot) = chosen_slot {
      self.weighted_degree[slot] = self.weighted_degree[slot].saturating_add(1);
    }
    exhausted_reason.map_or(CspSearchOutcome::Backtrack, CspSearchOutcome::Conflict)
  }
}

fn bit_is_set(bits: &[u64], idx: usize) -> bool {
  let block = idx / 64;
  if block >= bits.len() {
    return false;
  }
  let bit = 1u64 << (idx % 64);
  bits[block] & bit != 0
}

fn csp_word_indices(bits: &[u64]) -> impl Iterator<Item = usize> + '_ {
  bits.iter().copied().enumerate().flat_map(|(block, value)| {
    set_bit_positions(value).map(move |bit| block * 64 + bit)
  })
}

fn set_bit_positions(mut value: u64) -> impl Iterator<Item = usize> {
  std::iter::from_fn(move || {
    if value == 0 {
      return None;
    }
    let bit = value.trailing_zeros() as usize;
    value &= value - 1;
    Some(bit)
  })
}

fn bitset_intersection_count(a: &[u64], b: &[u64]) -> usize {
  let mut total = 0usize;
  let blocks = a.len().min(b.len());
  for i in 0..blocks {
    total += (a[i] & b[i]).count_ones() as usize;
  }
  total
}

fn run_attempt_csp<'a>(
  emitter: Option<Box<dyn ProgressEmitter + 'a>>,
  raw_rows: &[String],
  slots: &[Slot],
  component_dict: DictRef<'_>,
  full_dict_index: &OnceLock<WordIndex>,
  options: &ResolveOptions,
  whole_grid: bool,
  attempt: usize,
  attempt_start: Instant,
  next_log_at: &mut u64,
  abort_flag: Option<&AtomicBool>,
) -> std::result::Result<CspAttemptResult, CspAttemptFailure> {
  let attempt_options = if options.search_portfolio { let mut selected = options.clone(); selected.strong_propagation = attempt % 2 == 0; Some(selected) } else { None };
  let options = attempt_options.as_ref().unwrap_or(options);
  let abort_flag = abort_flag.or(options.stop_flag.as_deref());
  let fixed_grid = init_grid(raw_rows);
  let local_index;
  let index = match &component_dict {
    DictRef::Borrowed(dict) => full_dict_index.get_or_init(|| build_word_index(dict)),
    DictRef::Owned(dict) => {
      // A filtered dictionary has different word indices.
      local_index = build_word_index(dict);
      &local_index
    }
  };
  let dict = component_dict.as_ref();
  let (mut crosses, adjacency, _) = build_cross_data(slots);
  if whole_grid || !options.unique_words {
    for slot_crosses in &mut crosses {
      slot_crosses.sort_unstable_by_key(|cross| (cross.other, cross.i_self, cross.i_other));
    }
  }
  let total_slots = slots.len();
  let seed = options.seed.unwrap_or_else(|| SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .unwrap_or_default()
    .as_nanos() as u64)
    ^ ((attempt as u64) << 1);

  let mut state = SearchState {
    nodes: 0,
    backtracks: 0,
    zero_pick: 0,
    reject_intersect: 0,
    reject_forward: 0,
    start: attempt_start,
    aborted: false,
    abort_reason: None,
    last_fail: None,
  };

  let mut progress_ctx = ProgressCtx {
    emitter,
    label: options.label.clone(),
    attempt,
    restarts: options.restarts,
    engine: "csp",
    total_slots,
    next_log_at: if options.log_every_ms > 0 {
      *next_log_at
    } else {
      u64::MAX
    },
    next_log_node: if options.log_every_nodes > 0 {
      options.log_every_nodes
    } else {
      u64::MAX
    },
    log_every_ms: options.log_every_ms,
    log_every_nodes: options.log_every_nodes,
    stdout: options.progress_stdout,
    fail_stdout: options.fail_stdout,
  };
  maybe_report(&state, &mut progress_ctx, 0, total_slots, true, None);

  let mut search = CspSearch::new(slots, dict, options, crosses, adjacency, index, &fixed_grid, seed);
  let completed_search = if !options.strong_propagation || search.maintain_consistency(&mut state, abort_flag, None) {
    if whole_grid && options.strong_propagation && options.unique_words
      && options.required_words.is_empty() && total_slots <= u128::BITS as usize && !state.aborted
    {
      if options.first_solution {
        search.backjump_after_nodes = Some(FIRST_SOLUTION_BACKJUMP_NODES);
      } else {
        // Root propagation has no assignment dependencies.
        search.domain_reasons = Some(CspDomainReasons {
          slots: vec![0; total_slots],
          trail: Vec::new(),
        });
      }
    }
    if !options.first_solution && search.score_bound_is_safe {
      search.root_score_bound = search.optimistic_lower_bound();
    }
    let outcome = search.search(&mut state, &mut progress_ctx, abort_flag);
    matches!(outcome, CspSearchOutcome::Backtrack | CspSearchOutcome::Conflict(_))
  } else {
    // Initial propagation found a contradiction before making any guesses.
    true
  };
  if options.log_every_ms > 0 {
    *next_log_at = progress_ctx.next_log_at;
  }

  let assignment = match search.best_assignment.clone() {
    Some(assign) => assign,
    None => {
      emit_fail(&state, &mut progress_ctx);
      let failure = match state.abort_reason {
        Some("maxNodes" | "maxMs") => CspAttemptFailure::BudgetExhausted,
        None if completed_search && !state.aborted => CspAttemptFailure::NoSolution,
        _ => CspAttemptFailure::Interrupted,
      };
      return Err(failure);
    }
  };

  let mut grid = fixed_grid;
  for slot in slots {
    let word_idx = assignment[slot.id];
    let chars = &dict.chars[slot.len][word_idx];
    for (i, (r, c)) in slot.cells.iter().enumerate() {
      grid[*r][*c] = chars[i];
    }
  }

  // A completed weighted search either exhausted all improving branches or
  // reached the root lower bound. Cutoffs may still yield a usable incumbent.
  let optimal = whole_grid && !options.first_solution && !state.aborted
    && search.score_bound_is_safe;
  Ok(CspAttemptResult { grid, score: search.best_score, optimal })
}

fn solve_attempt_with_progress_direct_csp(
  env: &Env,
  progress: &JsFunction,
  rows: &[String],
  slots: &[Slot],
  dict: &Dict,
  full_dict_index: &OnceLock<WordIndex>,
  components: &[Vec<usize>],
  options: &ResolveOptions,
  attempt: usize,
) -> std::result::Result<CspAttemptResult, CspAttemptFailure> {
  let mut grid = init_grid(rows);
  let mut used_global: HashSet<String> = HashSet::new();
  let mut total_score: i64 = 0;
  let mut optimal = false;
  let attempt_start = Instant::now();
  let mut next_log_at = if options.log_every_ms > 0 {
    options.log_every_ms
  } else {
    u64::MAX
  };

  for comp in components {
    let sub_slots = remap_slots(slots, comp);
    let dict_for_comp = if options.unique_words && !used_global.is_empty() {
      DictRef::Owned(dict.filter(&used_global))
    } else {
      DictRef::Borrowed(dict)
    };

    let emitter: Box<dyn ProgressEmitter> = Box::new(DirectEmitter {
      env,
      callback: progress,
    });
    let solved = run_attempt_csp(
      Some(emitter),
      rows,
      &sub_slots,
      dict_for_comp,
      full_dict_index,
      options,
      components.len() == 1,
      attempt,
      attempt_start,
      &mut next_log_at,
      None,
    )?;

    if options.unique_words {
      for slot in &sub_slots {
        let word: String = slot.cells.iter().map(|(r, c)| solved.grid[*r][*c]).collect();
        used_global.insert(word);
      }
    }

    total_score = total_score.saturating_add(solved.score);
    optimal = solved.optimal;
    merge_grid(&mut grid, &solved.grid);
  }

  Ok(CspAttemptResult { grid, score: total_score, optimal })
}

fn solve_attempt_with_progress_tsfn_csp(
  progress: &Arc<ThreadsafeFunction<String>>,
  rows: &[String],
  slots: &[Slot],
  dict: &Dict,
  full_dict_index: &OnceLock<WordIndex>,
  components: &[Vec<usize>],
  options: &ResolveOptions,
  attempt: usize,
) -> std::result::Result<CspAttemptResult, CspAttemptFailure> {
  let mut grid = init_grid(rows);
  let mut used_global: HashSet<String> = HashSet::new();
  let mut total_score: i64 = 0;
  let mut optimal = false;
  let attempt_start = Instant::now();
  let mut next_log_at = if options.log_every_ms > 0 {
    options.log_every_ms
  } else {
    u64::MAX
  };

  for comp in components {
    let sub_slots = remap_slots(slots, comp);
    let dict_for_comp = if options.unique_words && !used_global.is_empty() {
      DictRef::Owned(dict.filter(&used_global))
    } else {
      DictRef::Borrowed(dict)
    };

    let emitter: Box<dyn ProgressEmitter> = Box::new(TsfnEmitter {
      callback: Arc::clone(progress),
      call_mode: ThreadsafeFunctionCallMode::NonBlocking,
      debug: options.debug_dlx,
      logged: false,
    });
    let solved = run_attempt_csp(
      Some(emitter),
      rows,
      &sub_slots,
      dict_for_comp,
      full_dict_index,
      options,
      components.len() == 1,
      attempt,
      attempt_start,
      &mut next_log_at,
      None,
    )?;

    if options.unique_words {
      for slot in &sub_slots {
        let word: String = slot.cells.iter().map(|(r, c)| solved.grid[*r][*c]).collect();
        used_global.insert(word);
      }
    }

    total_score = total_score.saturating_add(solved.score);
    optimal = solved.optimal;
    merge_grid(&mut grid, &solved.grid);
  }

  Ok(CspAttemptResult { grid, score: total_score, optimal })
}

fn solve_attempt_no_progress_csp(
  rows: &[String],
  slots: &[Slot],
  dict: &Dict,
  full_dict_index: &OnceLock<WordIndex>,
  components: &[Vec<usize>],
  options: &ResolveOptions,
  attempt: usize,
) -> std::result::Result<CspAttemptResult, CspAttemptFailure> {
  let mut grid = init_grid(rows);
  let mut used_global: HashSet<String> = HashSet::new();
  let mut total_score: i64 = 0;
  let mut optimal = false;
  let attempt_start = Instant::now();
  let mut next_log_at = if options.log_every_ms > 0 {
    options.log_every_ms
  } else {
    u64::MAX
  };

  for comp in components {
    let sub_slots = remap_slots(slots, comp);
    let dict_for_comp = if options.unique_words && !used_global.is_empty() {
      DictRef::Owned(dict.filter(&used_global))
    } else {
      DictRef::Borrowed(dict)
    };
    let solved = run_attempt_csp(
      None,
      rows,
      &sub_slots,
      dict_for_comp,
      full_dict_index,
      options,
      components.len() == 1,
      attempt,
      attempt_start,
      &mut next_log_at,
      None,
    )?;
    if options.unique_words {
      for slot in &sub_slots {
        let word: String = slot.cells.iter().map(|(r, c)| solved.grid[*r][*c]).collect();
        used_global.insert(word);
      }
    }
    total_score = total_score.saturating_add(solved.score);
    optimal = solved.optimal;
    merge_grid(&mut grid, &solved.grid);
  }

  Ok(CspAttemptResult { grid, score: total_score, optimal })
}

fn prepare_dlx_domains(
  slots: &[Slot], dict: &Dict, options: &ResolveOptions, fixed_grid: &[Vec<char>],
  index: WordIndex, crosses: Vec<Vec<Cross>>, adjacency: Vec<HashSet<usize>>,
  state: &mut SearchState, abort_flag: Option<&AtomicBool>,
) -> Option<(WordIndex, Vec<Vec<u64>>)> {
  let mut domains = CspSearch::new(slots, dict, options, crosses, adjacency, &index, fixed_grid, 1);
  // Domain consistency is preprocessing only; the subsequent search is DLX.
  // No candidate priorities, word scores or uniqueness constraints are relaxed.
  if !domains.maintain_consistency(state, abort_flag, None) || state.aborted { return None; }
  let pruned_domains = domains.domains.into_iter().map(|domain| domain.blocks).collect();
  Some((index, pruned_domains))
}

fn dlx_lcv_score(slot_id: usize, word_idx: usize, crosses: &[Vec<Cross>], slots: &[Slot], index: &WordIndex, dict: &Dict, domains: &[Vec<u64>]) -> i32 {
  let chars = &dict.chars[slots[slot_id].len][word_idx];
  crosses[slot_id].iter().map(|cross| {
    index.pos_index[slots[cross.other].len][cross.i_other].get(&chars[cross.i_self])
      .map(|support| bitset_intersection_count(&support.bits, &domains[cross.other]) as i32).unwrap_or(0)
  }).sum()
}

fn dlx_slot_cell_columns(
  slot: &Slot,
  cell_cols: &HashMap<(usize, usize), usize>,
  repeated: &[(usize, usize)],
) -> Vec<(usize, usize)> {
  slot.cells.iter().enumerate().filter_map(|(position, cell)| {
    let &column = cell_cols.get(cell)?;
    if repeated.iter().any(|&(_, next)| position == next) {
      return None;
    }
    Some((position, column))
  }).collect()
}

fn run_attempt_dlx<'a>(
  emitter: Option<Box<dyn ProgressEmitter + 'a>>,
  raw_rows: &[String],
  slots: &[Slot],
  dict: &Dict,
  options: &ResolveOptions,
  attempt: usize,
  attempt_start: Instant,
  next_log_at: &mut u64,
  abort_flag: Option<&AtomicBool>,
) -> Option<Vec<Vec<char>>> {
  let fixed_grid = init_grid(raw_rows);
  let mut index = build_word_index(dict);
  let (crosses, adjacency, intersection_cells) = build_cross_data(slots);
  let total_slots = slots.len();

  let mut state = SearchState { nodes: 0, backtracks: 0, zero_pick: 0, reject_intersect: 0, reject_forward: 0,
    start: attempt_start, aborted: false, abort_reason: None, last_fail: None };
  let mut progress_ctx = ProgressCtx {
    emitter, label: options.label.clone(), attempt, restarts: options.restarts, engine: "dlx", total_slots,
    next_log_at: if options.log_every_ms > 0 { *next_log_at } else { u64::MAX },
    next_log_node: if options.log_every_nodes > 0 { options.log_every_nodes } else { u64::MAX },
    log_every_ms: options.log_every_ms, log_every_nodes: options.log_every_nodes,
    stdout: options.progress_stdout, fail_stdout: options.fail_stdout,
  };
  let candidate_domains = if options.dlx_preprocess {
    match prepare_dlx_domains(slots, dict, options, &fixed_grid, index, crosses.clone(), adjacency.clone(), &mut state, abort_flag) {
      Some((prepared_index, domains)) => { index = prepared_index; Some(domains) },
      None => { emit_fail(&state, &mut progress_ctx); return None; },
    }
  } else { None };

  let mut columns: Vec<DlxColumn> = Vec::new();
  let mut nodes: Vec<DlxNode> = Vec::new();
  let mut col_meta: Vec<ColumnMeta> = Vec::new();

  let header = create_column(&mut columns, &mut nodes, true);
  col_meta.push(ColumnMeta::Other("root".to_string()));

  let mut slot_cols: Vec<usize> = vec![0; slots.len()];
  let mut slot_fail: Vec<Option<FailSlot>> = vec![None; slots.len()];
  for slot in slots {
    if slot.id < slot_fail.len() {
      slot_fail[slot.id] = Some(slot_to_fail(slot));
    }
  }
  for slot in slots {
    let col = create_column(&mut columns, &mut nodes, true);
    link_column(&mut columns, header, col);
    slot_cols[slot.id] = col;
    let meta = slot_fail
      .get(slot.id)
      .and_then(|s| s.clone())
      .unwrap_or_else(|| slot_to_fail(slot));
    col_meta.push(ColumnMeta::Slot(meta));
  }

  let mut cell_cols: HashMap<(usize, usize), usize> = HashMap::new();
  for key in intersection_cells.iter() {
    let col = create_column(&mut columns, &mut nodes, false);
    cell_cols.insert(*key, col);
    col_meta.push(ColumnMeta::Cell(key.0, key.1));
  }

  let mut word_cols: HashMap<String, usize> = HashMap::new();
  for word in options.required_words.keys() {
    let col = create_column(&mut columns, &mut nodes, true);
    link_column(&mut columns, header, col);
    word_cols.insert(word.clone(), col);
    col_meta.push(ColumnMeta::Word(word.clone()));
  }
  let mut rows: Vec<DlxRow> = Vec::new();

  let seed = options.seed.unwrap_or_else(|| SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .unwrap_or_default()
    .as_nanos() as u64)
    ^ (attempt as u64);
  let mut rng = Rng::new(seed);

  for slot in slots {
    if should_abort(&mut state, options, abort_flag) { emit_fail(&state, &mut progress_ctx); return None; }
    let len = slot.len;
    if len > dict.max_len {
      continue;
    }
    let word_list = &dict.words[len];
    if word_list.is_empty() {
      continue;
    }
    let repeated = repeated_cell_positions(slot);
    let slot_cell_columns = dlx_slot_cell_columns(slot, &cell_cols, &repeated);

    let mut candidates: Vec<usize> = (0..word_list.len()).filter(|&id| candidate_domains.as_ref().map(|domains| bit_is_set(&domains[slot.id], id)).unwrap_or(true)).collect();

    if options.lcv && candidates.len() > 1 {
      let mut scored: Vec<(i32, i64, u32, usize)> = Vec::with_capacity(candidates.len());
      for (i, &idx) in candidates.iter().enumerate() {
        if !slot_matches_grid(&fixed_grid, slot, &dict.chars[len][idx], &repeated) {
          continue;
        }
        let score = if !options.dlx_legacy_heuristic && candidate_domains.is_some() { dlx_lcv_score(slot.id, idx, &crosses, slots, &index, dict, candidate_domains.as_ref().unwrap()) } else { score_word(
          slot.id,
          idx,
          &crosses,
          slots,
          &index,
          dict,
        ) };
        let priority = word_priority(options, &word_list[idx]);
        let tie = if options.shuffle { rng.next_u32() } else { i as u32 };
        scored.push((score, priority, tie, idx));
      }
      sort_scored_candidates(&mut scored, options.lcv_priority_slack);
      candidates = scored.into_iter().map(|s| s.3).collect();
    } else if options.word_priority.is_some() && candidates.len() > 1 {
      let mut scored: Vec<(i64, u32, usize)> = Vec::with_capacity(candidates.len());
      for (i, &idx) in candidates.iter().enumerate() {
        if !slot_matches_grid(&fixed_grid, slot, &dict.chars[len][idx], &repeated) {
          continue;
        }
        let priority = word_priority(options, &word_list[idx]);
        let tie = if options.shuffle { rng.next_u32() } else { i as u32 };
        scored.push((priority, tie, idx));
      }
      scored.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
      candidates = scored.into_iter().map(|s| s.2).collect();
    } else {
      candidates.retain(|&idx| slot_matches_grid(&fixed_grid, slot, &dict.chars[len][idx], &repeated));
      if options.shuffle && candidates.len() > 1 {
      rng.shuffle(&mut candidates);
      }
    }

    for &word_idx in &candidates {
      let word = &word_list[word_idx];
      if !required_word_allows_slot(options, word, slot.id) {
        continue;
      }
      let row_id = rows.len();
      rows.push(DlxRow {
        slot_id: slot.id,
        len,
        word_idx,
      });
      let mut items: Vec<(usize, Option<char>)> = Vec::new();
      let slot_col = slot_cols[slot.id];
      items.push((slot_col, None));

      if options.unique_words || options.required_words.contains_key(word) {
        let wcol = *word_cols.entry(word.clone()).or_insert_with(|| {
          let col = create_column(&mut columns, &mut nodes, false);
          col_meta.push(ColumnMeta::Word(word.clone()));
          col
        });
        items.push((wcol, None));
      }

      let word_chars = &dict.chars[len][word_idx];
      for &(position, column) in &slot_cell_columns {
        items.push((column, Some(word_chars[position])));
      }

      add_row(&mut columns, &mut nodes, row_id, items);
    }
  }

  let mut matrix = DlxMatrix {
    columns,
    nodes,
    rows,
    header,
    undo_nodes: Vec::new(),
  };

  if options.debug_dlx {
    eprintln!(
      "[native-dlx] attempt {} emitter={} logEveryMs={} logEveryNodes={}",
      attempt,
      progress_ctx.emitter.is_some(),
      progress_ctx.log_every_ms,
      progress_ctx.log_every_nodes
    );
  }
  maybe_report(&state, &mut progress_ctx, 0, total_slots, true, None);

  let mut solution: Vec<usize> = Vec::new();
  let solved = search(
    &mut matrix,
    &mut state,
    &mut solution,
    options,
    &adjacency,
    dict,
    &mut progress_ctx,
    &col_meta,
    abort_flag,
  );
  if options.log_every_ms > 0 {
    *next_log_at = progress_ctx.next_log_at;
  }

  if !solved || state.aborted {
    emit_fail(&state, &mut progress_ctx);
    return None;
  }

  let mut grid = fixed_grid;
  for &node_idx in &solution {
    let row_id = matrix.nodes[node_idx].row_id;
    let row = &matrix.rows[row_id];
    let word_chars = &dict.chars[row.len][row.word_idx];
    let slot = &slots[row.slot_id];
    for (i, (r, c)) in slot.cells.iter().enumerate() {
      grid[*r][*c] = word_chars[i];
    }
  }

  Some(grid)
}

fn run_attempt_dlx_no_progress(
  raw_rows: &[String],
  slots: &[Slot],
  dict: &Dict,
  options: &ResolveOptions,
  attempt: usize,
  attempt_start: Instant,
  abort_flag: Option<&AtomicBool>,
) -> Option<Vec<Vec<char>>> {
  let fixed_grid = init_grid(raw_rows);
  let mut index = build_word_index(dict);
  let (crosses, adjacency, intersection_cells) = build_cross_data(slots);
  let mut state = SearchState { nodes: 0, backtracks: 0, zero_pick: 0, reject_intersect: 0, reject_forward: 0,
    start: attempt_start, aborted: false, abort_reason: None, last_fail: None };
  let candidate_domains = if options.dlx_preprocess {
    let (prepared_index, domains) = prepare_dlx_domains(slots, dict, options, &fixed_grid, index, crosses.clone(), adjacency, &mut state, abort_flag)?;
    index = prepared_index; Some(domains)
  } else { None };

  let mut columns: Vec<DlxColumn> = Vec::new();
  let mut nodes: Vec<DlxNode> = Vec::new();

  let header = create_column(&mut columns, &mut nodes, true);

  let mut slot_cols: Vec<usize> = vec![0; slots.len()];
  for slot in slots {
    let col = create_column(&mut columns, &mut nodes, true);
    link_column(&mut columns, header, col);
    slot_cols[slot.id] = col;
  }

  let mut cell_cols: HashMap<(usize, usize), usize> = HashMap::new();
  for key in intersection_cells.iter() {
    let col = create_column(&mut columns, &mut nodes, false);
    cell_cols.insert(*key, col);
  }

  let mut word_cols: HashMap<String, usize> = HashMap::new();
  for word in options.required_words.keys() {
    let col = create_column(&mut columns, &mut nodes, true);
    link_column(&mut columns, header, col);
    word_cols.insert(word.clone(), col);
  }
  let mut rows: Vec<DlxRow> = Vec::new();

  let seed = options.seed.unwrap_or_else(|| SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .unwrap_or_default()
    .as_nanos() as u64)
    ^ (attempt as u64);
  let mut rng = Rng::new(seed);

  for slot in slots {
    if should_abort(&mut state, options, abort_flag) { return None; }
    let len = slot.len;
    if len > dict.max_len {
      continue;
    }
    let word_list = &dict.words[len];
    if word_list.is_empty() {
      continue;
    }
    let repeated = repeated_cell_positions(slot);
    let slot_cell_columns = dlx_slot_cell_columns(slot, &cell_cols, &repeated);

    let mut candidates: Vec<usize> = (0..word_list.len()).filter(|&id| candidate_domains.as_ref().map(|domains| bit_is_set(&domains[slot.id], id)).unwrap_or(true)).collect();

    if options.lcv && candidates.len() > 1 {
      let mut scored: Vec<(i32, i64, u32, usize)> = Vec::with_capacity(candidates.len());
      for (i, &idx) in candidates.iter().enumerate() {
        if !slot_matches_grid(&fixed_grid, slot, &dict.chars[len][idx], &repeated) {
          continue;
        }
        let score = if !options.dlx_legacy_heuristic && candidate_domains.is_some() { dlx_lcv_score(slot.id, idx, &crosses, slots, &index, dict, candidate_domains.as_ref().unwrap()) } else { score_word(
          slot.id,
          idx,
          &crosses,
          slots,
          &index,
          dict,
        ) };
        let priority = word_priority(options, &word_list[idx]);
        let tie = if options.shuffle { rng.next_u32() } else { i as u32 };
        scored.push((score, priority, tie, idx));
      }
      sort_scored_candidates(&mut scored, options.lcv_priority_slack);
      candidates = scored.into_iter().map(|s| s.3).collect();
    } else if options.word_priority.is_some() && candidates.len() > 1 {
      let mut scored: Vec<(i64, u32, usize)> = Vec::with_capacity(candidates.len());
      for (i, &idx) in candidates.iter().enumerate() {
        if !slot_matches_grid(&fixed_grid, slot, &dict.chars[len][idx], &repeated) {
          continue;
        }
        let priority = word_priority(options, &word_list[idx]);
        let tie = if options.shuffle { rng.next_u32() } else { i as u32 };
        scored.push((priority, tie, idx));
      }
      scored.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
      candidates = scored.into_iter().map(|s| s.2).collect();
    } else {
      candidates.retain(|&idx| slot_matches_grid(&fixed_grid, slot, &dict.chars[len][idx], &repeated));
      if options.shuffle && candidates.len() > 1 {
      rng.shuffle(&mut candidates);
      }
    }

    for &word_idx in &candidates {
      let word = &word_list[word_idx];
      if !required_word_allows_slot(options, word, slot.id) {
        continue;
      }
      let row_id = rows.len();
      rows.push(DlxRow {
        slot_id: slot.id,
        len,
        word_idx,
      });
      let mut items: Vec<(usize, Option<char>)> = Vec::new();
      let slot_col = slot_cols[slot.id];
      items.push((slot_col, None));

      if options.unique_words || options.required_words.contains_key(word) {
        let wcol = *word_cols.entry(word.clone()).or_insert_with(|| {
          create_column(&mut columns, &mut nodes, false)
        });
        items.push((wcol, None));
      }

      let word_chars = &dict.chars[len][word_idx];
      for &(position, column) in &slot_cell_columns {
        items.push((column, Some(word_chars[position])));
      }

      add_row(&mut columns, &mut nodes, row_id, items);
    }
  }

  let mut matrix = DlxMatrix {
    columns,
    nodes,
    rows,
    header,
    undo_nodes: Vec::new(),
  };


  let mut solution: Vec<usize> = Vec::new();
  let solved = search_no_progress(
    &mut matrix,
    &mut state,
    &mut solution,
    options,
    abort_flag,
  );

  if !solved || state.aborted {
    return None;
  }

  let mut grid = fixed_grid;
  for &node_idx in &solution {
    let row_id = matrix.nodes[node_idx].row_id;
    let row = &matrix.rows[row_id];
    let word_chars = &dict.chars[row.len][row.word_idx];
    let slot = &slots[row.slot_id];
    for (i, (r, c)) in slot.cells.iter().enumerate() {
      grid[*r][*c] = word_chars[i];
    }
  }

  Some(grid)
}

fn score_word(
  slot_id: usize,
  word_idx: usize,
  crosses: &[Vec<Cross>],
  slots: &[Slot],
  index: &WordIndex,
  dict: &Dict,
) -> i32 {
  let word_chars = &dict.chars[slots[slot_id].len][word_idx];
  let mut score: i32 = 0;
  for cross in &crosses[slot_id] {
    let other_slot = &slots[cross.other];
    let count = count_candidates_at(other_slot.len, cross.i_other, word_chars[cross.i_self], index);
    if count == 0 {
      return -1;
    }
    score += count as i32;
  }
  score
}

fn sort_scored_candidates(candidates: &mut [(i32, i64, u32, usize)], priority_slack: i32) {
  if priority_slack <= 0 {
    candidates.sort_by_key(|&(support, priority, tie, _)| (Reverse(support), priority, tie));
    return;
  }

  let (lowest, highest) = candidates.iter().map(|entry| entry.0).fold(
    (i32::MAX, i32::MIN),
    |(lowest, highest), support| (lowest.min(support), highest.max(support)),
  );
  let span = i64::from(highest) - i64::from(lowest);
  let slack = i64::from(priority_slack);
  if span <= slack {
    candidates.sort_by_key(|&(support, priority, tie, _)| (priority, Reverse(support), tie));
    return;
  }

  // Pairwise threshold comparisons create cycles. Fixed support bands keep
  // a total order while allowing word priority to lead within each band.
  let band_width = slack + 1;
  candidates.sort_by_key(|&(support, priority, tie, _)| {
    let band = (i64::from(highest) - i64::from(support)) / band_width;
    (band, priority, Reverse(support), tie)
  });
}

fn word_priority(options: &ResolveOptions, word: &str) -> i64 {
  options
    .word_priority
    .as_ref()
    .and_then(|map| map.get(word).copied())
    .unwrap_or(0)
}

fn should_abort(
  state: &mut SearchState,
  options: &ResolveOptions,
  abort_flag: Option<&AtomicBool>,
) -> bool {
  if state.aborted {
    return true;
  }
  if let Some(flag) = abort_flag {
    if flag.load(Ordering::Acquire) {
      state.aborted = true;
      state.abort_reason = Some("found");
      return true;
    }
  }
  if let Some(max_ms) = options.max_ms {
    let elapsed = state.start.elapsed().as_millis() as u64;
    if elapsed >= max_ms {
      state.aborted = true;
      state.abort_reason = Some("maxMs");
      return true;
    }
  }
  if let Some(max_nodes) = options.max_nodes {
    if state.nodes >= max_nodes {
      state.aborted = true;
      state.abort_reason = Some("maxNodes");
      return true;
    }
  }
  false
}

fn choose_column(columns: &[DlxColumn], header: usize, legacy: bool) -> Option<usize> {
  let mut best: Option<usize> = None;
  let mut best_score = f64::INFINITY;
  let mut c = columns[header].right;
  while c != header {
    if !legacy {
      // Algorithm C's minimum-remaining-options rule. Learned weights only
      // break equal-size ties: they must never postpone forced/empty columns.
      if columns[c].size == 0 { return Some(c); }
      if best.map(|b| columns[c].size < columns[b].size ||
        (columns[c].size == columns[b].size && columns[c].weight > columns[b].weight)).unwrap_or(true) { best = Some(c); }
      c = columns[c].right;
      continue;
    }
    let denom = if columns[c].weight <= 0 { 1.0 } else { columns[c].weight as f64 };
    let score = columns[c].size as f64 / denom;
    if score < best_score {
      best_score = score;
      best = Some(c);
    }
    c = columns[c].right;
  }
  best
}

fn search(
  matrix: &mut DlxMatrix,
  state: &mut SearchState,
  solution: &mut Vec<usize>,
  options: &ResolveOptions,
  adjacency: &[HashSet<usize>],
  dict: &Dict,
  progress_ctx: &mut ProgressCtx<'_>,
  col_meta: &[ColumnMeta],
  abort_flag: Option<&AtomicBool>,
) -> bool {
  if matrix.columns[matrix.header].right == matrix.header {
    return true;
  }
  if should_abort(state, options, abort_flag) {
    return false;
  }

  let col = match choose_column(&matrix.columns, matrix.header, options.dlx_legacy_heuristic) {
    Some(c) => c,
    None => return false,
  };
  if matrix.columns[col].size == 0 {
    state.zero_pick += 1;
    let (slot, column) = match col_meta.get(col) {
      Some(meta) => {
        let slot = match meta {
          ColumnMeta::Slot(s) => Some(s.clone()),
          _ => None,
        };
        (slot, Some(meta_to_fail_column(meta)))
      }
      None => (
        None,
        Some(FailColumn {
          name: format!("col:{}", col),
          kind: "other".to_string(),
          slot: None,
          cell: None,
          word: None,
        }),
      ),
    };
    state.last_fail = Some(FailInfo {
      reason: "zero-pick",
      slot,
      column,
      limit: None,
    });
    return false;
  }

  cover(&mut matrix.columns, &mut matrix.nodes, col);
  let head = matrix.columns[col].head;
  let mut r = matrix.nodes[head].down;
  while r != head {
    solution.push(r);
    state.nodes += 1;
    let row_id = matrix.nodes[r].row_id;
    let row = &matrix.rows[row_id];
    let word = &dict.words[row.len][row.word_idx];
    let pick = ProgressLastPickRef {
      id: row.slot_id,
      len: row.len,
      degree: adjacency.get(row.slot_id).map(|s| s.len()).unwrap_or(0),
      candidates: matrix.columns[col].size,
      pattern: word,
    };
    maybe_report(
      state,
      progress_ctx,
      solution.len(),
      progress_ctx.total_slots,
      false,
      Some(pick),
    );
    if should_abort(state, options, abort_flag) {
      solution.pop();
      break;
    }

    let mut purified: Vec<(usize, usize)> = Vec::new();
    let mut conflict = false;
    let mut j = matrix.nodes[r].right;
    while j != r {
      if let Some(color) = matrix.nodes[j].color {
        let c = matrix.nodes[j].column;
        if let Some(existing) = matrix.columns[c].color {
          if existing != color {
            state.reject_intersect += 1;
            conflict = true;
            break;
          }
        }
        let mark = matrix.undo_nodes.len();
        if purify(&mut matrix.columns, &mut matrix.nodes, j, &mut matrix.undo_nodes) {
          purified.push((c, mark));
        }
      }
      j = matrix.nodes[j].right;
    }

    if conflict {
      while let Some((col_idx, mark)) = purified.pop() {
        unpurify(&mut matrix.columns, &mut matrix.nodes, col_idx, &mut matrix.undo_nodes, mark);
      }
      solution.pop();
      r = matrix.nodes[r].down;
      continue;
    }

    let mut covered: Vec<usize> = Vec::new();
    j = matrix.nodes[r].right;
    while j != r {
      if matrix.nodes[j].color.is_none() {
        let c = matrix.nodes[j].column;
        cover(&mut matrix.columns, &mut matrix.nodes, c);
        covered.push(c);
      }
      j = matrix.nodes[j].right;
    }

    if !should_abort(state, options, abort_flag)
      && search(matrix, state, solution, options, adjacency, dict, progress_ctx, col_meta, abort_flag)
    {
      return true;
    }

    while let Some(c) = covered.pop() {
      uncover(&mut matrix.columns, &mut matrix.nodes, c);
    }
    while let Some((col_idx, mark)) = purified.pop() {
      unpurify(&mut matrix.columns, &mut matrix.nodes, col_idx, &mut matrix.undo_nodes, mark);
    }

    solution.pop();
    r = matrix.nodes[r].down;
  }

  state.backtracks += 1;
  matrix.columns[col].weight = matrix.columns[col].weight.saturating_add(1);
  uncover(&mut matrix.columns, &mut matrix.nodes, col);
  false
}

fn search_no_progress(
  matrix: &mut DlxMatrix,
  state: &mut SearchState,
  solution: &mut Vec<usize>,
  options: &ResolveOptions,
  abort_flag: Option<&AtomicBool>,
) -> bool {
  if matrix.columns[matrix.header].right == matrix.header {
    return true;
  }
  if should_abort(state, options, abort_flag) {
    return false;
  }

  let col = match choose_column(&matrix.columns, matrix.header, options.dlx_legacy_heuristic) {
    Some(c) => c,
    None => return false,
  };
  if matrix.columns[col].size == 0 {
    state.zero_pick += 1;
    return false;
  }

  cover(&mut matrix.columns, &mut matrix.nodes, col);
  let head = matrix.columns[col].head;
  let mut r = matrix.nodes[head].down;
  while r != head {
    solution.push(r);
    state.nodes += 1;
    if should_abort(state, options, abort_flag) {
      solution.pop();
      break;
    }

    let mut purified: Vec<(usize, usize)> = Vec::new();
    let mut conflict = false;
    let mut j = matrix.nodes[r].right;
    while j != r {
      if let Some(color) = matrix.nodes[j].color {
        let c = matrix.nodes[j].column;
        if let Some(existing) = matrix.columns[c].color {
          if existing != color {
            state.reject_intersect += 1;
            conflict = true;
            break;
          }
        }
        let mark = matrix.undo_nodes.len();
        if purify(&mut matrix.columns, &mut matrix.nodes, j, &mut matrix.undo_nodes) {
          purified.push((c, mark));
        }
      }
      j = matrix.nodes[j].right;
    }

    if conflict {
      while let Some((col_idx, mark)) = purified.pop() {
        unpurify(&mut matrix.columns, &mut matrix.nodes, col_idx, &mut matrix.undo_nodes, mark);
      }
      solution.pop();
      r = matrix.nodes[r].down;
      continue;
    }

    let mut covered: Vec<usize> = Vec::new();
    j = matrix.nodes[r].right;
    while j != r {
      if matrix.nodes[j].color.is_none() {
        let c = matrix.nodes[j].column;
        cover(&mut matrix.columns, &mut matrix.nodes, c);
        covered.push(c);
      }
      j = matrix.nodes[j].right;
    }

    if !should_abort(state, options, abort_flag)
      && search_no_progress(matrix, state, solution, options, abort_flag)
    {
      return true;
    }

    while let Some(c) = covered.pop() {
      uncover(&mut matrix.columns, &mut matrix.nodes, c);
    }
    while let Some((col_idx, mark)) = purified.pop() {
      unpurify(&mut matrix.columns, &mut matrix.nodes, col_idx, &mut matrix.undo_nodes, mark);
    }

    solution.pop();
    r = matrix.nodes[r].down;
  }

  state.backtracks += 1;
  matrix.columns[col].weight = matrix.columns[col].weight.saturating_add(1);
  uncover(&mut matrix.columns, &mut matrix.nodes, col);
  false
}

fn maybe_report(
  state: &SearchState,
  ctx: &mut ProgressCtx<'_>,
  depth: usize,
  total_slots: usize,
  force: bool,
  last_pick: Option<ProgressLastPickRef<'_>>,
) {
  const STDOUT_MIN_MS: u64 = 5_000;
  if ctx.emitter.is_none() && !ctx.stdout {
    return;
  }
  if ctx.log_every_ms == 0 && ctx.log_every_nodes == 0 {
    return;
  }
  let elapsed_ms = state.start.elapsed().as_millis() as u64;
  if ctx.stdout && elapsed_ms < STDOUT_MIN_MS {
    return;
  }
  if !force && elapsed_ms < ctx.next_log_at && state.nodes < ctx.next_log_node {
    return;
  }
  let nodes_per_sec = if elapsed_ms > 0 {
    ((state.nodes as f64) / (elapsed_ms as f64 / 1000.0)).round() as u64
  } else {
    state.nodes
  };
  let unfilled = total_slots.saturating_sub(depth);
  let payload_last_pick = last_pick.map(|p| ProgressLastPick {
    id: p.id,
    len: p.len,
    degree: p.degree,
    candidates: p.candidates,
    pattern: p.pattern.to_string(),
  });
  let payload = ProgressPayload {
    label: ctx.label.clone(),
    attempt: ctx.attempt,
    restarts: ctx.restarts,
    engine: ctx.engine.to_string(),
    nodes: state.nodes,
    elapsed_ms,
    nodes_per_sec,
    unfilled,
    depth,
    last_pick: payload_last_pick,
    stats: ProgressStats {
      reject_intersect: state.reject_intersect,
      reject_forward: state.reject_forward,
      zero_pick: state.zero_pick,
      backtracks: state.backtracks,
    },
  };

  if ctx.stdout {
    let label = payload.label.clone().unwrap_or_else(|| "solve".to_string());
    let sec = (payload.elapsed_ms as f64) / 1000.0;
    let pick = if let Some(p) = &payload.last_pick {
      format!(
        "slot={} len={} cand={} deg={} patt={}",
        p.id, p.len, p.candidates, p.degree, p.pattern
      )
    } else {
      "slot=-".to_string()
    };
    let stats = format!(
      "rej=I:{} F:{} Z:{} bt={}",
      payload.stats.reject_intersect,
      payload.stats.reject_forward,
      payload.stats.zero_pick,
      payload.stats.backtracks
    );
    println!(
      "[progress][{}#{}/{}] {:.1}s nps={} nodes={} unfilled={} depth={} {} {}",
      label,
      payload.attempt,
      payload.restarts,
      sec,
      payload.nodes_per_sec,
      payload.nodes,
      payload.unfilled,
      payload.depth,
      pick,
      stats
    );
  }

  if let Ok(json) = serde_json::to_string(&payload) {
    if let Some(emitter) = ctx.emitter.as_mut() {
      emitter.emit(json);
    }
  }
  if ctx.log_every_ms > 0 {
    ctx.next_log_at = elapsed_ms + ctx.log_every_ms;
  }
  if ctx.log_every_nodes > 0 {
    ctx.next_log_node = state.nodes + ctx.log_every_nodes;
  }
}

fn emit_fail(state: &SearchState, ctx: &mut ProgressCtx<'_>) {
  if ctx.emitter.is_none() && !ctx.fail_stdout {
    return;
  }
  if state.aborted && matches!(state.abort_reason, Some("found")) {
    return;
  }
  let (reason, detail) = if state.aborted {
    let limit = state.abort_reason.map(|s| s.to_string());
    (
      "aborted",
      limit.map(|l| FailDetail {
        slot: None,
        limit: Some(l),
        column: None,
      }),
    )
  } else if let Some(info) = &state.last_fail {
    (
      info.reason,
      Some(FailDetail {
        slot: info.slot.clone(),
        limit: info.limit.map(|s| s.to_string()),
        column: info.column.clone(),
      }),
    )
  } else {
    ("no-solution", None)
  };

  let payload = FailPayload {
    kind: "fail".to_string(),
    label: ctx.label.clone(),
    attempt: ctx.attempt,
    engine: ctx.engine.to_string(),
    reason: reason.to_string(),
    detail,
  };

  if ctx.fail_stdout {
    let label = payload.label.clone().unwrap_or_else(|| "solve".to_string());
    let detail_str = payload
      .detail
      .as_ref()
      .and_then(|d| {
        if let Some(col) = &d.column {
          match col.kind.as_str() {
            "slot" => col.slot.as_ref().map(|s| {
              format!("slot#{} r={} c={} dir={} len={}", s.id, s.r, s.c, s.dir, s.len)
            }),
            "cell" => col.cell.as_ref().map(|c| format!("cell r={} c={}", c.r, c.c)),
            "word" => col.word.as_ref().map(|w| format!("word {}", w)),
            _ => Some(format!("column {}", col.name)),
          }
        } else if let Some(slot) = &d.slot {
          Some(format!("slot#{} r={} c={} dir={} len={}", slot.id, slot.r, slot.c, slot.dir, slot.len))
        } else if let Some(limit) = &d.limit {
          Some(format!("limit {}", limit))
        } else {
          None
        }
      })
      .unwrap_or_default();
    if detail_str.is_empty() {
      println!("[fail][{}#{}] {}", label, payload.attempt, payload.reason);
    } else {
      println!(
        "[fail][{}#{}] {} ({})",
        label, payload.attempt, payload.reason, detail_str
      );
    }
  }

  if let Ok(json) = serde_json::to_string(&payload) {
    if let Some(emitter) = ctx.emitter.as_mut() {
      emitter.emit(json);
    }
  }
}

fn create_column(
  columns: &mut Vec<DlxColumn>,
  nodes: &mut Vec<DlxNode>,
  primary: bool,
) -> usize {
  let col_idx = columns.len();
  let head_idx = nodes.len();
  nodes.push(DlxNode {
    column: col_idx,
    left: head_idx,
    right: head_idx,
    up: head_idx,
    down: head_idx,
    row_id: usize::MAX,
    color: None,
  });
  columns.push(DlxColumn {
    size: 0,
    left: col_idx,
    right: col_idx,
    primary,
    color: None,
    weight: 1,
    head: head_idx,
  });
  col_idx
}

fn link_column(columns: &mut Vec<DlxColumn>, header: usize, col: usize) {
  let left = columns[header].left;
  columns[col].right = header;
  columns[col].left = left;
  columns[left].right = col;
  columns[header].left = col;
}

fn add_row(
  columns: &mut Vec<DlxColumn>,
  nodes: &mut Vec<DlxNode>,
  row_id: usize,
  items: Vec<(usize, Option<char>)>,
) {
  if items.is_empty() {
    return;
  }
  let mut idxs: Vec<usize> = Vec::with_capacity(items.len());
  for (col_idx, color) in items {
    let node_idx = nodes.len();
    nodes.push(DlxNode {
      column: col_idx,
      left: node_idx,
      right: node_idx,
      up: node_idx,
      down: node_idx,
      row_id,
      color,
    });
    idxs.push(node_idx);

    let head = columns[col_idx].head;
    let up = nodes[head].up;
    nodes[node_idx].down = head;
    nodes[node_idx].up = up;
    nodes[up].down = node_idx;
    nodes[head].up = node_idx;
    columns[col_idx].size += 1;
  }

  let len = idxs.len();
  for i in 0..len {
    nodes[idxs[i]].left = idxs[(i + len - 1) % len];
    nodes[idxs[i]].right = idxs[(i + 1) % len];
  }
}

fn cover(columns: &mut Vec<DlxColumn>, nodes: &mut Vec<DlxNode>, col: usize) {
  if columns[col].primary {
    let left = columns[col].left;
    let right = columns[col].right;
    columns[left].right = right;
    columns[right].left = left;
  }
  let head = columns[col].head;
  let mut r = nodes[head].down;
  while r != head {
    let mut j = nodes[r].right;
    while j != r {
      // Algorithm C: compatible nodes of an already purified secondary item
      // stay linked. They cannot affect any later choice while its color is fixed.
      if nodes[j].color.is_some() && columns[nodes[j].column].color == nodes[j].color { j = nodes[j].right; continue; }
      let down = nodes[j].down;
      let up = nodes[j].up;
      nodes[down].up = up;
      nodes[up].down = down;
      columns[nodes[j].column].size -= 1;
      j = nodes[j].right;
    }
    r = nodes[r].down;
  }
}

fn uncover(columns: &mut Vec<DlxColumn>, nodes: &mut Vec<DlxNode>, col: usize) {
  let head = columns[col].head;
  let mut r = nodes[head].up;
  while r != head {
    let mut j = nodes[r].left;
    while j != r {
      if nodes[j].color.is_some() && columns[nodes[j].column].color == nodes[j].color { j = nodes[j].left; continue; }
      columns[nodes[j].column].size += 1;
      let down = nodes[j].down;
      let up = nodes[j].up;
      nodes[down].up = j;
      nodes[up].down = j;
      j = nodes[j].left;
    }
    r = nodes[r].up;
  }
  if columns[col].primary {
    let left = columns[col].left;
    let right = columns[col].right;
    columns[left].right = col;
    columns[right].left = col;
  }
}

fn purify(
  columns: &mut Vec<DlxColumn>,
  nodes: &mut Vec<DlxNode>,
  node_idx: usize,
  removed: &mut Vec<usize>,
) -> bool {
  let color = match nodes[node_idx].color {
    Some(c) => c,
    None => return false,
  };
  let col = nodes[node_idx].column;
  if columns[col].color.is_some() {
    return false;
  }
  columns[col].color = Some(color);
  let head = columns[col].head;
  let mut r = nodes[head].down;
  while r != head {
    if nodes[r].color != Some(color) {
      let mut j = nodes[r].right;
      while j != r {
        if nodes[j].color.is_some() && columns[nodes[j].column].color == nodes[j].color { j = nodes[j].right; continue; }
        let down = nodes[j].down;
        let up = nodes[j].up;
        if nodes[down].up != j || nodes[up].down != j {
          j = nodes[j].right;
          continue;
        }
        nodes[down].up = up;
        nodes[up].down = down;
        columns[nodes[j].column].size -= 1;
        removed.push(j);
        j = nodes[j].right;
      }
    }
    r = nodes[r].down;
  }
  true
}

fn unpurify(
  columns: &mut Vec<DlxColumn>,
  nodes: &mut Vec<DlxNode>,
  col: usize,
  removed: &mut Vec<usize>,
  mark: usize,
) {
  while removed.len() > mark {
    let j = removed.pop().unwrap();
    columns[nodes[j].column].size += 1;
    let down = nodes[j].down;
    let up = nodes[j].up;
    nodes[down].up = j;
    nodes[up].down = j;
  }
  columns[col].color = None;
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn lcv_bands_prevent_cycles_for_partially_overlapping_supports() {
    let candidates = [(0, 0, 0, 0), (20, 1, 0, 1), (40, 2, 0, 2)];
    for permutation in [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]] {
      let mut ordered = permutation.map(|i| candidates[i]);
      sort_scored_candidates(&mut ordered, 24);
      assert_eq!(ordered.map(|entry| entry.3), [1, 2, 0]);
    }
  }

  #[test]
  fn lcv_keeps_support_first_with_zero_slack_and_priority_first_in_one_band() {
    let candidates = [(20, 4, 0, 0), (10, 1, 0, 1), (20, 3, 1, 2), (20, 3, 1, 3)];
    let mut support_first = candidates;
    sort_scored_candidates(&mut support_first, 0);
    assert_eq!(support_first.map(|entry| entry.3), [2, 3, 0, 1]);

    let mut priority_first = candidates;
    sort_scored_candidates(&mut priority_first, 10);
    assert_eq!(priority_first.map(|entry| entry.3), [1, 2, 3, 0]);
  }

  #[test]
  fn lcv_bands_handle_extreme_support_and_priority_values() {
    let candidates = [
      (i32::MIN, i64::MIN, 0, 0),
      (i32::MAX, i64::MAX, 0, 1),
      (0, i64::MIN + 1, 0, 2),
      (-1, 0, 0, 3),
      (i32::MAX, i64::MAX, 0, 4),
    ];
    let mut support_first = candidates;
    sort_scored_candidates(&mut support_first, 0);
    assert_eq!(support_first.map(|entry| entry.3), [1, 4, 2, 3, 0]);
    let mut banded = candidates;
    sort_scored_candidates(&mut banded, i32::MAX);
    assert_eq!(banded.map(|entry| entry.3), [2, 1, 4, 0, 3]);
  }

  #[test]
  fn repeated_slot_cell_requires_the_same_letter_in_both_engines() {
    let mut fixture = serde_json::json!({
      "rows": ["#.", "#."],
      "slots": [
        {"len": 3, "cells": [[0, 0], [0, 1], [0, 0]]},
        {"len": 2, "cells": [[0, 0], [1, 1]]},
      ],
      "dict": {"3": ["ABC", "ABA"], "2": ["AD"]},
    });
    for words in [serde_json::json!(["ABC", "ABA"]), serde_json::json!(["ABC"])] {
      fixture["dict"]["3"] = words.clone();
      let expected = if words.as_array().unwrap().len() == 2 {
        Some(vec!["AB".to_string(), "#D".to_string()])
      } else {
        None
      };
      for strong in [false, true] {
        let input = serde_json::from_value(fixture.clone()).unwrap();
        let options = resolve_options(SolveOptionsInput {
          strong_propagation: Some(strong),
          ..Default::default()
        });
        let result = solve_csp_internal(None, input, options, None, None);
        assert_eq!(result.rows, expected);
      }
      for preprocess in [false, true] {
        let input = serde_json::from_value(fixture.clone()).unwrap();
        let options = resolve_options(SolveOptionsInput {
          dlx_preprocess: Some(preprocess),
          ..Default::default()
        });
        let result = solve_dlx_internal(None, input, options, None, None);
        assert_eq!(result, expected);
      }
    }
  }

  #[test]
  fn csp_unique_split_keeps_the_word_needed_by_the_later_component() {
    let fixture = serde_json::json!({
      "rows": ["..#", "...", "##.", "###", "..#"],
      "slots": [
        {"len": 2, "cells": [[0, 0], [0, 1]], "allowedWords": ["PA", "QB"]},
        {"len": 2, "cells": [[1, 2], [2, 2]], "allowedWords": ["CR", "DS"]},
        {"len": 2, "cells": [[1, 1], [1, 2]], "allowedWords": ["XC", "YD"]},
        {"len": 2, "cells": [[0, 1], [1, 1]], "allowedWords": ["AX", "BY"]},
        {"len": 2, "cells": [[4, 0], [4, 1]], "allowedWords": ["YD"]},
      ],
      "dict": {"2": ["AX", "BY", "YD", "XC", "PA", "QB", "CR", "DS"]},
    });
    for lcv in [false, true] {
      for first_solution in [false, true] {
        let input = serde_json::from_value(fixture.clone()).unwrap();
        let mut options = csp_options();
        options.strong_propagation = true;
        options.split_components = true;
        options.first_solution = first_solution;
        options.lcv = lcv;
        let rows = solve_csp_internal(None, input, options, None, None).rows.unwrap();
        assert_eq!(rows, ["PA#", ".XC", "##R", "###", "YD#"]);
      }
    }
  }

  #[test]
  fn csp_delayed_backjump_restores_the_activation_subtree() {
    struct CancelAtNode<'a> {
      flag: &'a AtomicBool,
      node: u64,
    }

    impl ProgressEmitter for CancelAtNode<'_> {
      fn emit(&mut self, json: String) {
        let event: serde_json::Value = serde_json::from_str(&json).unwrap();
        if event["nodes"].as_u64() == Some(self.node) {
          self.flag.store(true, Ordering::Release);
        }
      }
    }

    let slots: Vec<_> = [
      (0..4).map(|c| (2, c)).collect::<Vec<_>>(),
      (0..3).map(|r| (r, 0)).collect(),
      vec![(0, 0), (0, 1)],
      vec![(0, 1), (1, 1)],
      (2..7).map(|r| (r, 1)).collect(),
      (2..8).map(|r| (r, 3)).collect(),
      (2..9).map(|r| (r, 2)).collect(),
    ].into_iter().enumerate().map(|(id, cells)| Slot {
      id, len: cells.len(), cells, allowed_words: None,
    }).collect();
    let dict = Dict::from_map(HashMap::from([
      ("2".to_string(), ["AA", "BB"].map(str::to_string).to_vec()),
      ("3".to_string(), ["AXK", "BXK"].map(str::to_string).to_vec()),
      ("4".to_string(), ["KACX", "KBCY", "KADY"].map(str::to_string).to_vec()),
      ("5".to_string(), ["ALLLL", "BLLLL"].map(str::to_string).to_vec()),
      ("6".to_string(), ["XRRRRR", "YRRRRR"].map(str::to_string).to_vec()),
      ("7".to_string(), ["CRRRRRR", "DRRRRRR"].map(str::to_string).to_vec()),
    ]));
    let index = build_word_index(&dict);
    let grid = vec![vec!['.'; 4]; 9];
    let mut deltas = Vec::new();

    for (begin, cancel, cap) in [
      (1, false, None),
      (FIRST_SOLUTION_BACKJUMP_NODES, false, None),
      (FIRST_SOLUTION_BACKJUMP_NODES, true, None),
      (FIRST_SOLUTION_BACKJUMP_NODES, false, Some(FIRST_SOLUTION_BACKJUMP_NODES)),
    ] {
      let mut options = csp_options();
      options.strong_propagation = true;
      options.first_solution = true;
      options.max_nodes = cap;
      options.lcv = false;
      let (mut crosses, adjacency, _) = build_cross_data(&slots);
      for crossing in &mut crosses {
        crossing.sort_unstable_by_key(|cross| (cross.other, cross.i_self, cross.i_other));
      }
      let mut search = CspSearch::new(&slots, &dict, &options, crosses, adjacency, &index, &grid, 0);
      let mut state = SearchState {
        nodes: 0, backtracks: 0, zero_pick: 0, reject_intersect: 0, reject_forward: 0,
        start: Instant::now(), aborted: false, abort_reason: None, last_fail: None,
      };
      // The ancestor removes one word before reasons are enabled. The active
      // subtree still has two choices in slot 0 and an independent contradiction.
      search.assigned[6] = Some(0);
      search.assigned_count = 1;
      let gid = search.word_gid_by_len[7][0];
      search.used_gid_count[gid] = 1;
      search.current_score = search.score_delta(7, 0);
      assert!(search.apply_forward(6, 0, &mut state));
      assert!(search.maintain_consistency(&mut state, None, Some(0)));
      assert_eq!(search.domain_counts[0], 2);
      assert!(!search.trail.is_empty());
      let domain_mark = search.trail.len();
      let before: Vec<_> = search.domains.iter()
        .map(|domain| (domain.blocks.clone(), domain.nonempty.clone(), domain.nonempty_count))
        .collect();
      let counts = search.domain_counts.clone();
      let assigned = search.assigned.clone();
      let used = search.used_gid_count.clone();

      search.backjump_after_nodes = Some(FIRST_SOLUTION_BACKJUMP_NODES);
      state.nodes = begin;
      let cancelled = AtomicBool::new(false);
      let mut context = ProgressCtx {
        emitter: cancel.then(|| Box::new(CancelAtNode { flag: &cancelled, node: begin + 2 })
          as Box<dyn ProgressEmitter>),
        label: None, attempt: 1, restarts: 1, engine: "csp", total_slots: slots.len(),
        next_log_at: u64::MAX, next_log_node: begin + 1, log_every_ms: 0,
        log_every_nodes: 1, stdout: false, fail_stdout: false,
      };
      let outcome = search.search(&mut state, &mut context, Some(&cancelled));
      assert!(search.domain_reasons.is_none());
      assert_eq!(search.trail.len(), domain_mark);
      assert_eq!(search.domain_counts, counts);
      assert_eq!(search.assigned, assigned);
      assert_eq!(search.used_gid_count, used);
      for (domain, (blocks, nonempty, nonempty_count)) in search.domains.iter().zip(before) {
        assert_eq!(domain.blocks, blocks);
        assert_eq!(domain.nonempty, nonempty);
        assert_eq!(domain.nonempty_count, nonempty_count);
      }
      if cancel || cap.is_some() {
        assert!(matches!(outcome, CspSearchOutcome::Stop));
        assert_eq!(state.abort_reason, Some(if cancel { "found" } else { "maxNodes" }));
        assert_eq!(state.nodes - begin, if cancel { 2 } else { 0 });
      } else {
        assert!(matches!(outcome, CspSearchOutcome::Backtrack));
        deltas.push(state.nodes - begin);
      }
    }
    assert!(deltas[0] > deltas[1], "{deltas:?}");
  }

  #[test]
  fn csp_complement_explains_only_actual_removals() {
    let mut source: Vec<_> = ('A'..='C')
      .flat_map(|first| ['D', 'E', 'F', 'G'].map(move |second| format!("{first}{second}Z")))
      .collect();
    source.extend(["ADY", "BDY", "CDY", "DDY"].map(str::to_string));
    let common_target: Vec<_> = ('A'..='C')
      .flat_map(|first| ['M', 'N', 'O', 'P'].map(move |second| format!("{first}{second}")))
      .collect();
    let mut options = csp_options();
    options.strong_propagation = true;
    let grid = vec![vec!['.'; 3]; 4];

    for (extra_in_dict, extra_in_domain) in [(false, false), (true, false), (true, true)] {
      let mut target = common_target.clone();
      if extra_in_dict {
        target.extend(["DM", "DN", "DO"].map(str::to_string));
      }
      let dict = Dict::from_map(HashMap::from([
        ("2".to_string(), target),
        ("3".to_string(), source.clone()),
        ("4".to_string(), ["ZRRR", "YRRR"].map(str::to_string).to_vec()),
      ]));
      let slots = vec![
        Slot { id: 0, len: 4, cells: vec![(0, 2), (1, 2), (2, 2), (3, 2)], allowed_words: None },
        Slot { id: 1, len: 3, cells: vec![(0, 0), (0, 1), (0, 2)], allowed_words: None },
        Slot {
          id: 2, len: 2, cells: vec![(0, 0), (1, 0)],
          allowed_words: (!extra_in_domain).then(|| common_target.iter().map(|word| word.chars().collect()).collect()),
        },
      ];
      let (crosses, adjacency, _) = build_cross_data(&slots);
      let index = build_word_index(&dict);
      let mut search = CspSearch::new(&slots, &dict, &options, crosses, adjacency, &index, &grid, 0);
      search.domain_reasons = Some(CspDomainReasons { slots: vec![0; 3], trail: Vec::new() });
      let mut state = SearchState {
        nodes: 0, backtracks: 0, zero_pick: 0, reject_intersect: 0, reject_forward: 0,
        start: Instant::now(), aborted: false, abort_reason: None, last_fail: None,
      };
      search.assigned[0] = Some(0);
      assert!(search.apply_forward(0, 0, &mut state));
      // Trigger the complement path: 12 live source words, 4 exclusions and at
      // least 12 words in the target. The source has the first slot as a cause.
      assert_eq!(search.domain_counts[1], 12);
      assert_eq!(dict.words[3].len() - search.domain_counts[1], 4);
      assert!(search.domain_counts[2] >= 12);
      assert_eq!(search.domain_reasons.as_ref().unwrap().slots, [0, 1, 0]);
      let domain_mark = search.trail.len();
      let reason_mark = search.domain_reasons.as_ref().unwrap().trail.len();
      assert!(search.maintain_consistency(&mut state, None, Some(0)));
      assert_eq!(search.domain_counts[2], 12);
      assert!(state.last_fail.is_none());
      assert_eq!(search.domain_reasons.as_ref().unwrap().slots, [0, 1, u128::from(extra_in_domain)]);
      if extra_in_domain {
        assert!(search.trail.len() > domain_mark);
        assert_eq!(search.domain_reasons.as_ref().unwrap().trail.len(), reason_mark + 1);
      } else {
        assert_eq!(search.trail.len(), domain_mark);
        assert_eq!(search.domain_reasons.as_ref().unwrap().trail.len(), reason_mark);
      }
    }
  }

  #[test]
  fn csp_single_component_probe_stops_on_cancellation() {
    struct CancellingEmitter<'a> {
      cancelled: &'a AtomicBool,
      events: &'a mut Vec<serde_json::Value>,
    }

    impl ProgressEmitter for CancellingEmitter<'_> {
      fn emit(&mut self, json: String) {
        let event: serde_json::Value = serde_json::from_str(&json).unwrap();
        if event["nodes"].as_u64() == Some(1) {
          self.cancelled.store(true, Ordering::Release);
        }
        self.events.push(event);
      }
    }

    let slots: Vec<_> = [
      vec![(0, 0), (0, 1)], vec![(1, 0), (1, 1)],
      vec![(0, 0), (1, 0)], vec![(0, 1), (1, 1)],
    ].into_iter().enumerate().map(|(id, cells)| Slot {
      id, len: cells.len(), cells, allowed_words: None,
    }).collect();
    let rows = ["..".to_string(), "..".to_string()];
    let dict = Dict::from_map(HashMap::from([("2".to_string(),
      ["AB", "CD", "AC", "BD", "AD", "CB"].into_iter().map(str::to_string).collect(),
    )]));
    let index = OnceLock::new();
    let mut options = csp_options();
    options.strong_propagation = true;
    options.split_components = true;
    options.first_solution = true;
    options.log_every_nodes = 1;
    options.max_nodes = Some(40_000);
    options.max_ms = Some(1_500);
    let mut next_log_at = u64::MAX;
    let ready = run_attempt_csp(None, &rows, &slots, DictRef::Borrowed(&dict), &index,
      &options, true, 1, Instant::now(), &mut next_log_at, None);
    assert!(ready.is_ok());

    let cancelled = AtomicBool::new(false);
    let mut events = Vec::new();
    let emitter = Box::new(CancellingEmitter { cancelled: &cancelled, events: &mut events });
    let stopped = run_attempt_csp(Some(emitter), &rows, &slots, DictRef::Borrowed(&dict), &index,
      &options, true, 1, Instant::now(), &mut next_log_at, Some(&cancelled));
    assert!(stopped.is_err());
    assert!(cancelled.load(Ordering::Relaxed));
    assert_eq!(events.len(), 2);
    assert_eq!(events[0]["nodes"].as_u64(), Some(0));
    assert_eq!(events[1]["nodes"].as_u64(), Some(1));
    assert!(events.iter().all(|item| item["type"] != "fail"));
  }

  #[test]
  fn csp_backjump_reasons_follow_real_removals_and_undo() {
    let mut double: Vec<String> = ["AZ", "BZ", "ZZ", "QY", "WY", "XY"]
      .into_iter().map(str::to_string).collect();
    double.extend((0..376).map(|offset| format!("Q{}", char::from_u32(0x4000 + offset).unwrap())));
    double.push("AZ".to_string());
    let dict = Dict::from_map(HashMap::from([
      ("2".to_string(), double),
      ("3".to_string(), ["AXC", "BXB", "CWW", "BWW", "CWX", "DXW"]
        .into_iter().map(str::to_string).collect()),
    ]));
    let slot = |id, cells: Vec<_>, words: &[&str]| Slot {
      id,
      len: cells.len(),
      cells,
      allowed_words: Some(words.iter().map(|word| word.chars().collect()).collect()),
    };
    let slots = vec![
      slot(0, vec![(0, 0), (0, 1)], &["AZ", "BZ", "ZZ"]),
      slot(1, vec![(0, 0), (1, 0), (2, 0)], &["AXC", "BXB"]),
      slot(2, vec![(2, 0), (2, 1), (2, 2)], &["CWW", "BWW", "CWX"]),
      slot(3, vec![(4, 0), (4, 1), (4, 2)], &["CWW", "DXW"]),
      slot(4, vec![(5, 0), (5, 1)], &["AZ", "QY"]),
      slot(5, vec![(2, 2), (3, 2)], &["WY", "XY"]),
    ];
    let (crosses, adjacency, _) = build_cross_data(&slots);
    let mut options = csp_options();
    options.strong_propagation = true;
    let index = build_word_index(&dict);
    let grid = vec![vec!['.'; 3]; 6];
    let mut search = CspSearch::new(&slots, &dict, &options, crosses, adjacency, &index, &grid, 0);
    search.domain_reasons = Some(CspDomainReasons { slots: vec![0; slots.len()], trail: Vec::new() });
    let mut state = SearchState {
      nodes: 0, backtracks: 0, zero_pick: 0, reject_intersect: 0, reject_forward: 0,
      start: Instant::now(), aborted: false, abort_reason: None, last_fail: None,
    };
    let alias = dict.words[2].len() - 1;
    assert!(search.domains[4].is_sparse());
    assert!(search.domain_has_word(4, alias));
    assert_eq!(search.domains[4].nonempty_count, 2);

    // The older assignment narrows slot 2 without touching slot 1.
    search.assigned[5] = Some(4);
    assert!(search.apply_forward(5, 4, &mut state));
    assert!(search.maintain_consistency(&mut state, None, Some(0)));
    assert_eq!(search.domain_reasons.as_ref().unwrap().slots, [0, 0, 1 << 5, 0, 0, 0]);

    let domain_mark = search.trail.len();
    let reason_mark = search.domain_reasons.as_ref().unwrap().trail.len();
    search.assigned[0] = Some(0);
    assert!(search.apply_forward(0, 0, &mut state));
    assert_eq!(search.domain_reasons.as_ref().unwrap().slots, [0, 1, 1 << 5, 0, 1, 0]);
    assert!(!search.domain_has_word(4, alias));
    assert_eq!(search.domains[4].nonempty_count, 1);
    assert!(search.maintain_consistency(&mut state, None, Some(domain_mark)));
    let both = (1 << 5) | 1;
    // Arc revision transfers the cause to slot 2, whose singleton then
    // excludes the same spelling from slot 3. The reverse arc is a no-op.
    assert_eq!(search.domain_reasons.as_ref().unwrap().slots, [0, 1, both, both, 1, 0]);
    assert_eq!(&search.domain_counts[1..5], &[1, 1, 1, 1]);

    search.undo_to(domain_mark);
    search.domain_reasons.as_mut().unwrap().undo_to(reason_mark);
    assert_eq!(search.domain_reasons.as_ref().unwrap().slots, [0, 0, 1 << 5, 0, 0, 0]);
    assert_eq!(&search.domain_counts[1..5], &[2, 2, 2, 3]);
    assert!(search.domain_has_word(4, alias));
    assert_eq!(search.domains[4].nonempty_count, 2);

    search.assigned[0] = Some(2);
    assert!(!search.apply_forward(0, 2, &mut state));
    assert_eq!(search.domain_reasons.as_ref().unwrap().slots[1], 1);
    let failure = state.last_fail.unwrap();
    assert_eq!(failure.reason, "forward-check");
    assert_eq!(failure.slot.unwrap().id, 1);
  }

  fn csp_options() -> ResolveOptions {
    normalize_csp_options(resolve_options(SolveOptionsInput {
      shuffle: Some(false),
      lcv: Some(true),
      lcv_priority_slack: Some(0),
      restarts: Some(1),
      unique_words: Some(true),
      split_components: Some(false),
      max_ms: None,
      max_nodes: None,
      parallel_restarts: Some(1),
      log_every_ms: Some(0),
      log_every_nodes: Some(0),
      label: None,
      debug_dlx: Some(false),
      progress_stdout: Some(false),
      fail_stdout: Some(false),
      word_priority: None,
      strong_propagation: Some(false),
      seed: None,
      search_portfolio: None,
      first_solution: None,
      dlx_preprocess: None,
      dlx_legacy_heuristic: None,
      required_words: None,
    }))
  }

  #[test]
  fn csp_weighted_restart_distinguishes_optimum_from_a_capped_incumbent() {
    let rows = ["..".to_string(), "#.".to_string()];
    let slots = [
      Slot {
        id: 0, len: 2, cells: vec![(0, 0), (0, 1)],
        allowed_words: Some(HashSet::from([vec!['A', 'B'], vec!['A', 'X']])),
      },
      Slot {
        id: 1, len: 2, cells: vec![(0, 1), (1, 1)],
        allowed_words: Some(HashSet::from([vec!['B', 'C'], vec!['X', 'Y']])),
      },
    ];
    let dict = Dict::from_map(HashMap::from([("2".to_string(),
      ["AB", "AX", "BC", "XY"].map(str::to_string).to_vec(),
    )]));
    let index = OnceLock::new();
    let mut options = csp_options();
    options.lcv = false;
    options.strong_propagation = true;
    options.word_priority = Some(HashMap::from([
      ("AX".to_string(), 1), ("BC".to_string(), 10), ("XY".to_string(), 1),
    ]));

    for (max_nodes, optimal, first_row) in [(3, false, "AB"), (10, true, "AX")] {
      options.max_nodes = Some(max_nodes);
      let mut next_log_at = u64::MAX;
      let solution = run_attempt_csp(
        None, &rows, &slots, DictRef::Borrowed(&dict), &index, &options,
        true, 1, Instant::now(), &mut next_log_at, None,
      ).unwrap();
      assert_eq!(solution.optimal, optimal);
      assert_eq!(grid_to_strings(&solution.grid)[0], first_row);
    }
  }

  #[test]
  fn csp_sat_small_grid() {
    for (strong, portfolio) in [(false, false), (true, false), (false, true)] {
    let input = SolveInput {
      rows: vec!["..".to_string(), "..".to_string()],
      slots: vec![
        SlotInput {
          allowed_words: None,
          len: 2,
          cells: vec![[0, 0], [0, 1]],
        },
        SlotInput {
          allowed_words: None,
          len: 2,
          cells: vec![[1, 0], [1, 1]],
        },
        SlotInput {
          allowed_words: None,
          len: 2,
          cells: vec![[0, 0], [1, 0]],
        },
        SlotInput {
          allowed_words: None,
          len: 2,
          cells: vec![[0, 1], [1, 1]],
        },
      ],
      dict: HashMap::from([(
        "2".to_string(),
        vec![
          "AB".to_string(),
          "CD".to_string(),
          "AC".to_string(),
          "BD".to_string(),
          "AD".to_string(),
          "CB".to_string(),
        ],
      )]),
      options: None,
    };

    let mut options = csp_options(); options.strong_propagation = strong;
    if portfolio { options.search_portfolio = true; options.first_solution = true; options.restarts = 2; options.parallel_restarts = 2; options.max_ms = Some(1000); options.seed = Some(12345); options.shuffle = true; }
    let solved = solve_csp_internal(None, input, options, None, None).rows;
    assert!(solved.is_some(), "expected SAT instance to be solved");
    let grid = solved.unwrap();
    let chars: Vec<Vec<char>> = grid.iter().map(|row| row.chars().collect()).collect();
    let words = vec![grid[0].clone(), grid[1].clone(), vec![chars[0][0], chars[1][0]].iter().collect::<String>(), vec![chars[0][1], chars[1][1]].iter().collect::<String>()];
    assert_eq!(words.iter().collect::<HashSet<_>>().len(), 4);
    assert!(words.iter().all(|word| ["AB", "CD", "AC", "BD", "AD", "CB"].contains(&word.as_str())));
    }
  }

  #[test]
  fn csp_unsat_returns_none() {
    for (strong, portfolio) in [(false, false), (true, false), (false, true)] {
    let input = SolveInput {
      rows: vec!["..".to_string(), "..".to_string()],
      slots: vec![
        SlotInput {
          allowed_words: None,
          len: 2,
          cells: vec![[0, 0], [0, 1]],
        },
        SlotInput {
          allowed_words: None,
          len: 2,
          cells: vec![[0, 1], [1, 1]],
        },
      ],
      dict: HashMap::from([("2".to_string(), vec!["AA".to_string(), "CC".to_string()])]),
      options: None,
    };

    let mut options = csp_options(); options.strong_propagation = strong;
    if portfolio { options.search_portfolio = true; options.first_solution = true; options.restarts = 2; options.parallel_restarts = 2; options.max_ms = Some(1000); options.seed = Some(12345); options.shuffle = true; }
    let solved = solve_csp_internal(None, input, options, None, None);
    assert!(solved.rows.is_none(), "expected UNSAT instance to return None");
    assert!(!solved.budget_exhausted);
    }
  }

  #[test]
  fn csp_unbounded_forces_single_restart() {
    let raw = resolve_options(SolveOptionsInput {
      restarts: Some(4),
      parallel_restarts: Some(4),
      ..Default::default()
    });
    let normalized = normalize_csp_options(raw);
    assert_eq!(normalized.restarts, 1);
    assert_eq!(normalized.parallel_restarts, 1);
  }

  #[test]
  fn csp_lcv_handles_duplicate_spellings_and_slot_word_filters() {
    let slots = [
      Slot {
        id: 0,
        len: 2,
        cells: vec![(0, 0), (0, 1)],
        allowed_words: None,
      },
      Slot {
        id: 1,
        len: 2,
        cells: vec![(0, 1), (1, 1)],
        allowed_words: Some(HashSet::from([vec!['А', 'А'], vec!['Б', 'А']])),
      },
    ];
    let dict = Dict::from_map(HashMap::from([(
      "2".to_string(),
      ["АА", "АА", "АБ", "БА", "БВ", "ВБ"]
        .into_iter()
        .map(str::to_owned)
        .collect(),
    )]));
    for (unique_words, expected) in [(true, [3, 2, 5, 0, 1, 4]), (false, [0, 1, 3, 2, 5, 4])] {
      let mut options = csp_options();
      options.unique_words = unique_words;
      let (crosses, adjacency, _) = build_cross_data(&slots);
      let index = build_word_index(&dict);
      let mut search = CspSearch::new(
        &slots,
        &dict,
        &options,
        crosses,
        adjacency,
        &index,
        &[vec!['.', '.'], vec!['.', '.']],
        0,
      );
      assert_eq!(search.order_candidates(0), expected);
    }
  }

  #[test]
  fn csp_initial_domain_respects_partial_blocks_and_fixed_letters() {
    let mut words = vec!["АА".to_string(); 64];
    words.extend(["БА".to_string(), "АБ".to_string()]);
    let dict = Dict::from_map(HashMap::from([("2".to_string(), words)]));
    let index = build_word_index(&dict);
    let options = csp_options();
    let slot = Slot {
      id: 0,
      len: 2,
      cells: vec![(0, 0), (0, 1)],
      allowed_words: None,
    };
    assert_eq!(
      csp_initial_domain(&slot, &dict, &options, &index, &[vec!['.', '#']]),
      (vec![u64::MAX, 3], 66),
    );
    assert_eq!(
      csp_initial_domain(&slot, &dict, &options, &index, &[vec!['А', '.']]),
      (vec![u64::MAX, 2], 65),
    );
    assert_eq!(
      csp_initial_domain(&slot, &dict, &options, &index, &[vec!['Я', '.']]),
      (vec![0, 0], 0),
    );
  }

  #[test]
  fn csp_restarts_use_the_filtered_dictionary_index_for_later_components() {
    for parallel_restarts in [1, 2] {
      let input = SolveInput {
        rows: vec!["А.#..".to_string(), "###..".to_string()],
        slots: vec![
          SlotInput {
            allowed_words: Some(vec!["АА".to_string()]),
            len: 2,
            cells: vec![[0, 0], [0, 1]],
          },
          SlotInput {
            allowed_words: Some(vec!["АА".to_string(), "БВ".to_string()]),
            len: 2,
            cells: vec![[0, 3], [0, 4]],
          },
          SlotInput {
            allowed_words: Some(vec!["ГД".to_string()]),
            len: 2,
            cells: vec![[1, 3], [1, 4]],
          },
          SlotInput {
            allowed_words: Some(vec!["БГ".to_string()]),
            len: 2,
            cells: vec![[0, 3], [1, 3]],
          },
          SlotInput {
            allowed_words: Some(vec!["ВД".to_string()]),
            len: 2,
            cells: vec![[0, 4], [1, 4]],
          },
        ],
        dict: HashMap::from([(
          "2".to_string(),
          ["АА", "БВ", "ГД", "БГ", "ВД"]
            .into_iter()
            .map(str::to_owned)
            .collect(),
        )]),
        options: None,
      };
      let mut options = csp_options();
      options.restarts = 2;
      options.parallel_restarts = parallel_restarts;
      options.max_nodes = Some(100);
      options.split_components = true;
      options.strong_propagation = true;
      let solved = solve_csp_internal(None, input, options, None, None).rows;
      assert_eq!(solved, Some(vec!["АА#БВ".to_string(), "###ГД".to_string()]));
    }
  }

  #[test]
  fn csp_restarts_when_one_component_consumed_a_required_unique_word() {
    let fixture = serde_json::json!({
      "rows": ["..", "##", ".."],
      "slots": [
        {"len": 2, "cells": [[0, 0], [0, 1]], "allowedWords": ["AB", "BA"]},
        {"len": 2, "cells": [[2, 0], [2, 1]], "allowedWords": ["AB"]},
      ],
      "dict": {"2": ["AB", "BA"]},
    });
    let mut options = csp_options();
    options.strong_propagation = true;
    options.first_solution = true;
    options.shuffle = true;
    options.seed = Some(2);
    options.split_components = true;
    options.max_nodes = Some(200);
    let input = serde_json::from_value(fixture.clone()).unwrap();
    assert!(solve_csp_internal(None, input, options.clone(), None, None).rows.is_none());

    options.restarts = 2;
    let input = serde_json::from_value(fixture).unwrap();
    let solved = solve_csp_internal(None, input, options, None, None).rows.unwrap();
    assert_eq!(solved, ["BA", "##", "AB"]);
  }

  #[test]
  fn csp_restarts_after_a_whole_grid_node_cutoff() {
    let fixture = serde_json::json!({
      "rows": ["..#", "#.."],
      "slots": [
        {"len": 2, "cells": [[0, 0], [0, 1]], "allowedWords": ["AB", "XY"]},
        {"len": 2, "cells": [[0, 1], [1, 1]], "allowedWords": ["BC", "YZ"]},
        {"len": 2, "cells": [[1, 1], [1, 2]], "allowedWords": ["ZW", "ZX"]},
      ],
      "dict": {"2": ["AB", "XY", "BC", "YZ", "ZW", "ZX"]},
    });
    let mut options = csp_options();
    options.first_solution = true;
    options.lcv = false;
    options.search_portfolio = true;
    options.max_nodes = Some(4);
    // The first portfolio attempt spends a node on BC before finding YZ.
    let input = serde_json::from_value(fixture.clone()).unwrap();
    let exhausted = solve_csp_internal(None, input, options.clone(), None, None);
    assert!(exhausted.rows.is_none());
    assert!(exhausted.budget_exhausted);

    options.restarts = 2;
    let input = serde_json::from_value(fixture).unwrap();
    let solved = solve_csp_internal(None, input, options, None, None);
    assert!(!solved.budget_exhausted);
    assert_eq!(solved.rows.unwrap(), ["XY#", "#ZW"]);
  }

  #[test]
  fn csp_domain_restores_nonempty_blocks_after_nested_pruning() {
    let original = vec![u64::MAX; 130];
    let mut domain = CspDomain::new(original.clone());
    let mut count = 130 * 64;
    let mut trail = Vec::new();
    let mut first_mask = vec![0; 130];
    for block in [0, 2, 63, 64, 128, 129] {
      first_mask[block] = 0b111;
    }

    domain.intersect(0, &mut count, &mut trail, Some(&first_mask));
    assert!(domain.is_sparse());
    assert_eq!(domain.nonempty_count, 6);
    assert_eq!(count, 18);
    assert_eq!(
      domain.word_indices().collect::<Vec<_>>(),
      csp_word_indices(&first_mask).collect::<Vec<_>>(),
    );
    let prior_trail_length = trail.len();
    let second_mask = first_mask.iter().take(129).map(|bits| bits & 0b1).collect::<Vec<_>>();
    assert_eq!(domain.intersection_count(&second_mask), 5);
    assert!(domain.has_intersection(&second_mask));
    assert!(!domain.has_intersection(&[0; 130]));
    domain.intersect(0, &mut count, &mut trail, Some(&second_mask));
    domain.remove_words(0, &mut count, &mut trail, &[0, 64 * 64]);
    assert_eq!(count, 3);
    assert_eq!(domain.nonempty_count, 3);
    assert_eq!(
      trail[prior_trail_length..].iter().map(|entry| entry.block).collect::<Vec<_>>(),
      [0, 2, 63, 64, 128, 129, 0, 64],
    );

    while trail.len() > prior_trail_length {
      let change = trail.pop().unwrap();
      domain.undo_removal(change.block, change.removed);
    }
    assert_eq!(domain.blocks, first_mask);
    assert_eq!(domain.nonempty_count, 6);
    for change in trail.into_iter().rev() {
      domain.undo_removal(change.block, change.removed);
    }
    assert_eq!(domain.blocks, original);
    assert_eq!(domain.nonempty_count, 130);
  }

  #[test]
  fn dlx_mrv_never_postpones_forced_columns() {
    let mut columns = Vec::new(); let mut nodes = Vec::new();
    let header = create_column(&mut columns, &mut nodes, true);
    let forced = create_column(&mut columns, &mut nodes, true);
    let large = create_column(&mut columns, &mut nodes, true);
    link_column(&mut columns, header, forced); link_column(&mut columns, header, large);
    columns[forced].size = 1; columns[large].size = 100; columns[large].weight = 1000;
    assert_eq!(choose_column(&columns, header, false), Some(forced));
    assert_eq!(choose_column(&columns, header, true), Some(large));
    columns[large].size = 0;
    assert_eq!(choose_column(&columns, header, false), Some(large));
  }

  #[test]
  fn dlx_preprocessing_preserves_exhaustive_solutions() {
    let words = ["AB", "CD", "AC", "BD", "AD", "CB"];
    for bits in 1..64 {
      let domain: Vec<&str> = words.iter().enumerate().filter(|(id, _)| bits & (1 << id) != 0).map(|(_, word)| *word).collect();
      for unique in [true, false] {
        let mut expected = false;
        for a in &domain { for b in &domain {
          let across: Vec<Vec<char>> = vec![a.chars().collect(), b.chars().collect()];
          let down1 = vec![across[0][0], across[1][0]].iter().collect::<String>();
          let down2 = vec![across[0][1], across[1][1]].iter().collect::<String>();
          if domain.contains(&down1.as_str()) && domain.contains(&down2.as_str()) &&
            (!unique || [*a, *b, down1.as_str(), down2.as_str()].iter().collect::<HashSet<_>>().len() == 4) { expected = true; }
        } }
        for preprocess in [true, false] {
          let input: SolveInput = serde_json::from_value(serde_json::json!({
            "rows": ["..", ".."], "slots": [
              {"len":2,"cells":[[0,0],[0,1]]}, {"len":2,"cells":[[1,0],[1,1]]},
              {"len":2,"cells":[[0,0],[1,0]]}, {"len":2,"cells":[[0,1],[1,1]]}
            ], "dict": {"2":domain}
          })).unwrap();
          let mut options = csp_options(); options.unique_words = unique; options.dlx_preprocess = preprocess;
          let solved = solve_dlx_internal(None, input, options, None, None);
          assert_eq!(solved.is_some(), expected, "domain={:?}, unique={}, preprocess={}", domain, unique, preprocess);
          if let Some(grid) = solved {
            let chars: Vec<Vec<char>> = grid.iter().map(|row| row.chars().collect()).collect();
            let answers = vec![grid[0].clone(), grid[1].clone(), vec![chars[0][0], chars[1][0]].iter().collect::<String>(), vec![chars[0][1], chars[1][1]].iter().collect::<String>()];
            assert!(answers.iter().all(|word| domain.contains(&word.as_str())));
            if unique { assert_eq!(answers.iter().collect::<HashSet<_>>().len(), 4); }
          }
        }
      }
    }
  }

  #[test]
  fn dlx_seed_fixed_letters_and_progress_paths_agree() {
    let slots = vec![
      Slot { allowed_words: None, id: 0, len: 3, cells: vec![(0,0),(0,1),(0,2)] },
      Slot { allowed_words: None, id: 1, len: 3, cells: vec![(1,0),(1,1),(1,2)] },
      Slot { allowed_words: None, id: 2, len: 3, cells: vec![(2,0),(2,1),(2,2)] },
      Slot { allowed_words: None, id: 3, len: 3, cells: vec![(0,0),(1,0),(2,0)] },
      Slot { allowed_words: None, id: 4, len: 3, cells: vec![(0,1),(1,1),(2,1)] },
      Slot { allowed_words: None, id: 5, len: 3, cells: vec![(0,2),(1,2),(2,2)] },
    ];
    let dict = Dict::from_map(HashMap::from([("3".to_string(), vec!["АБВ", "ГДЕ", "ЖЗИ", "АГЖ", "БДЗ", "ВЕИ"].iter().map(|w| w.to_string()).collect())]));
    let rows = vec!["А..".to_string(), "...".to_string(), "...".to_string()];
    let mut options = csp_options(); options.seed = Some(12345); options.shuffle = true;
    let a = run_attempt_dlx_no_progress(&rows, &slots, &dict, &options, 1, Instant::now(), None).unwrap();
    let b = run_attempt_dlx_no_progress(&rows, &slots, &dict, &options, 1, Instant::now(), None).unwrap();
    let c = run_attempt_dlx(None, &rows, &slots, &dict, &options, 1, Instant::now(), &mut 0, None).unwrap();
    assert_eq!(a, b); assert_eq!(b, c); assert_eq!(a[0][0], 'А');
    let words: Vec<String> = slots.iter().map(|slot| slot.cells.iter().map(|&(r,c)| a[r][c]).collect()).collect();
    assert_eq!(words.iter().collect::<HashSet<_>>().len(), 6);
    assert!(words.iter().all(|word| dict.words[3].contains(word)));
  }
}
