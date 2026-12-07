use super::*;
use model::*;
use std::sync::{atomic::AtomicBool, Arc};
fn control() -> Control {
    Control::new(Arc::new(AtomicBool::new(false)), None)
}
fn covered(groups: &[matching::Group], m: &matching::Match) -> usize {
    let mut used = std::collections::HashSet::new();
    for (g, o) in m.selected.iter().enumerate() {
        if let Some(o) = o {
            for &r in &groups[g].options[*o].resources {
                assert!(used.insert(r), "resource claimed twice");
            }
        }
    }
    used.len()
}
fn exhaustive(groups: &[matching::Group], at: usize, used: u64) -> usize {
    if at == groups.len() {
        return used.count_ones() as usize;
    }
    let mut best = exhaustive(groups, at + 1, used);
    for o in &groups[at].options {
        let bits = o.resources.iter().fold(0u64, |b, &r| b | (1 << r));
        if bits & used == 0 {
            best = best.max(exhaustive(groups, at + 1, bits | used));
        }
    }
    best
}
#[test]
fn matching_agrees_with_exhaustive_small_graphs() {
    let mut rng = Rng(123456789);
    let ctl = control();
    for _ in 0..400 {
        let groups: Vec<_> = (0..1 + rng.int(6))
            .map(|start| {
                let double = rng.next() < 0.5;
                let options = (0..rng.int(4))
                    .map(|_| {
                        let a = rng.int(6);
                        let b = (a + 1 + rng.int(5)) % 6;
                        matching::OptionClue {
                            code: 1,
                            resources: (if double { vec![a, b] } else { vec![a] }).into(),
                        }
                    })
                    .collect();
                matching::Group {
                    start,
                    dirs: (if double { vec![6, 8] } else { vec![6] }).into(),
                    options,
                }
            })
            .collect();
        let expected = exhaustive(&groups, 0, 0);
        let actual = matching::match_groups(&groups, 6, 100_000, false, &ctl);
        assert!(actual.exhaustive);
        assert_eq!(covered(&groups, &actual), expected);
        let full = matching::match_groups(&groups, 6, 100_000, true, &ctl);
        assert_eq!(
            full.selected.iter().all(Option::is_some),
            expected == groups.iter().map(|g| g.dirs.len).sum::<usize>()
        );
    }
}
#[test]
fn matching_budget_never_certifies_a_greedy_deficit() {
    let groups = vec![
        matching::Group {
            start: 0,
            dirs: vec![6, 8].into(),
            options: vec![
                matching::OptionClue {
                    code: 1,
                    resources: vec![0, 1].into(),
                },
                matching::OptionClue {
                    code: 2,
                    resources: vec![2, 3].into(),
                },
            ],
        },
        matching::Group {
            start: 1,
            dirs: vec![6].into(),
            options: vec![matching::OptionClue {
                code: 1,
                resources: vec![0].into(),
            }],
        },
        matching::Group {
            start: 2,
            dirs: vec![8].into(),
            options: vec![matching::OptionClue {
                code: 1,
                resources: vec![1].into(),
            }],
        },
    ];
    let bounded = matching::match_groups(&groups, 4, 0, false, &control());
    assert!(!bounded.exhaustive);
    assert_eq!(bounded.choices, 0);
    assert_eq!(covered(&groups, &bounded), 2);
    let full = matching::match_groups(&groups, 4, 16, false, &control());
    assert!(full.exhaustive);
    assert_eq!(covered(&groups, &full), 4);
}
#[test]
fn incremental_runs_survive_trials_rollbacks_and_paired_commits() {
    let mut rng = Rng(1456789);
    for (rows, cols) in [(5, 7), (23, 31), (40, 40)] {
        for _ in 0..2 {
            let mut mask = Mask {
                rows,
                cols,
                cells: (0..rows * cols)
                    .map(|_| match rng.int(5) {
                        0 => CLUE,
                        4 => CUTOUT,
                        _ => LETTER,
                    })
                    .collect(),
            };
            let mut index = topology::RunIndex::new(&mask);
            for step in 0..80 {
                assert_eq!(index.runs(&mask, &[]), topology::scan(&mask));
                let changes = [rng.int(mask.cells.len()), rng.int(mask.cells.len())];
                let previous = [mask.cells[changes[0]], mask.cells[changes[1]]];
                for &i in &changes {
                    mask.flip(i);
                }
                assert_eq!(index.runs(&mask, &changes), topology::scan(&mask));
                if step % 2 == 1 {
                    index.commit(&mask, &changes);
                } else {
                    for (id, &i) in changes.iter().enumerate() {
                        mask.cells[i] = previous[id];
                    }
                }
            }
        }
    }
}
#[test]
fn canonical_geometry_and_distance_ignore_reflections() {
    let m = Mask {
        rows: 3,
        cols: 4,
        cells: b"#***%*#***#*".to_vec(),
    };
    let variants = search::variants(&m);
    let fp = search::fingerprint(&m);
    for v in variants {
        assert_eq!(search::distance(&fp, &v), 0.0);
    }
    assert_eq!(search::distance(&fp, "#*/**"), 1.0);
}

#[test]
fn early_similarity_predicate_matches_the_full_distance() {
    let mut rng = Rng(0x25d3_726c);
    for (rows, cols) in [(2, 3), (5, 5), (16, 22), (23, 31), (40, 40)] {
        for _ in 0..512 {
            let random = |rng: &mut Rng| [LETTER, CLUE, CUTOUT][rng.int(3)];
            let m = Mask {
                rows,
                cols,
                cells: (0..rows * cols).map(|_| random(&mut rng)).collect(),
            };
            let left = search::fingerprint(&m);
            let mut nearby = m.clone();
            let changes = rng.int(rows * cols);
            for _ in 0..changes {
                let cell = rng.int(rows * cols);
                nearby.cells[cell] = random(&mut rng);
            }
            for right in search::variants(&nearby) {
                assert_eq!(
                    search::too_similar(&left, &right, rows, cols),
                    search::distance(&left, &right) < 0.12,
                );
            }
            assert!(!search::too_similar(&left, "#*/**", rows, cols));
        }
    }
    let full = "#####/#####/#####/#####/#####";
    let two = "**###/#####/#####/#####/#####";
    let three = "***##/#####/#####/#####/#####";
    assert!(search::too_similar(full, two, 5, 5));
    assert!(!search::too_similar(full, three, 5, 5));
}
#[test]
fn cancellation_prevents_any_search_or_random_consumption() {
    let json = r#"{"request":{"rows":40,"cols":40,"pictures":{"mode":"auto","count":0},"cutoutPresetId":"none"},"rngPosition":123,"arrows":[{"code":24,"directions":[6],"offsets":[[0,-1]],"renderDirections":[6]}]}"#;
    let input: Input = serde_json::from_str(json).unwrap();
    input.validate().unwrap();
    let ctl = Control::new(Arc::new(AtomicBool::new(true)), None);
    let out = search::generate(&input, &ctl);
    assert!(out.stopped);
    assert!(out.candidate.is_none());
    assert_eq!(out.rng_position, 123);
    assert!(out.diagnostics.is_empty());
}
#[test]
fn input_validation_rejects_unsafe_dimensions_and_arrow_tables() {
    let json = r#"{"request":{"rows":41,"cols":40,"pictures":{"mode":"auto","count":0},"cutoutPresetId":"none"},"rngPosition":123,"arrows":[{"code":24,"directions":[6],"offsets":[[0,-1]],"renderDirections":[6]}]}"#;
    let mut input: Input = serde_json::from_str(json).unwrap();
    assert!(input.validate().is_err());
    input.request.rows = 40;
    let mut invalid_arrows = input.arrows.to_vec();
    invalid_arrows[0].directions = vec![255];
    input.arrows = invalid_arrows.into();
    assert!(input.validate().is_err());
}

#[test]
fn manual_pictures_allow_3x3_alongside_ordinary_sizes() {
    let json = r#"{"request":{"rows":15,"cols":11,"pictures":{"mode":"manual","items":[{"width":3,"height":3},{"width":4,"height":5}]},"cutoutPresetId":"none"},"rngPosition":123,"arrows":[{"code":24,"directions":[6],"offsets":[[0,-1]],"renderDirections":[6]}]}"#;
    let mut input: Input = serde_json::from_str(json).unwrap();
    assert!(input.validate().is_ok());
    for (width, height) in [(3, 4), (4, 3), (2, 3), (3, 2), (41, 4)] {
        input.request.pictures = Pictures::Manual {
            items: vec![Size { width, height }],
        };
        assert!(input.validate().is_err());
    }
}

#[test]
fn only_expected_3x3_components_count_as_small_pictures() {
    let small = Picture {
        row: 0,
        col: 0,
        width: 3,
        height: 3,
    };
    let ordinary_clues = Picture {
        col: 4,
        ..small.clone()
    };
    let large = Picture {
        row: 4,
        col: 0,
        width: 4,
        height: 4,
    };
    let mut mask = Mask {
        rows: 8,
        cols: 8,
        cells: vec![LETTER; 64],
    };
    for p in [&small, &ordinary_clues, &large] {
        for row in p.row..p.row + p.height {
            for col in p.col..p.col + p.width {
                mask.cells[row * mask.cols + col] = CLUE;
            }
        }
    }
    assert!(geometry::same_pictures(&mask, std::slice::from_ref(&large)));
    assert!(!geometry::same_pictures(
        &mask,
        std::slice::from_ref(&small)
    ));
    assert!(geometry::same_pictures(&mask, &[large.clone(), small]));
    let wrong_location = Picture {
        row: 1,
        ..ordinary_clues
    };
    assert!(!geometry::same_pictures(&mask, &[large, wrong_location]));
}

#[test]
fn disjoint_components_preserve_choices_with_interleaved_resources() {
    let copies = 20;
    let mut groups = Vec::new();
    for copy in 0..copies {
        let option = |code, a, b| matching::OptionClue {
            code,
            resources: vec![copy + a * copies, copy + b * copies].into(),
        };
        groups.push(matching::Group {
            start: copy * 3,
            dirs: vec![6, 8].into(),
            options: vec![option(1, 0, 1), option(2, 2, 3)],
        });
        for r in 0..2 {
            groups.push(matching::Group {
                start: copy * 3 + 1 + r,
                dirs: vec![6].into(),
                options: vec![matching::OptionClue {
                    code: 3,
                    resources: vec![copy + r * copies].into(),
                }],
            });
        }
    }
    let full = matching::match_groups(&groups, copies * 4, 100_000, false, &control());
    assert!(full.exhaustive);
    assert_eq!(covered(&groups, &full), copies * 4);
    for copy in 0..copies {
        assert_eq!(full.selected[copy * 3], Some(1));
    }
    let limited = matching::match_groups(&groups, copies * 4, 0, false, &control());
    assert!(!limited.exhaustive);
    assert_eq!(limited.choices, 0);
    assert_eq!(covered(&groups, &limited), copies * 2);
}

#[test]
fn mandatory_runs_match_shared_typescript_fixtures() {
    let fixtures: serde_json::Value =
        serde_json::from_str(include_str!("../../../scripts/fixtures/template-runs.json")).unwrap();
    let arrows: ArrowTable = serde_json::from_value(fixtures["arrows"].clone()).unwrap();
    for case in fixtures["cases"].as_array().unwrap() {
        let rows: Vec<String> = serde_json::from_value(case["mask"].clone()).unwrap();
        let codes: Vec<Vec<u16>> = serde_json::from_value(case["codes"].clone()).unwrap();
        let mask = Mask {
            rows: rows.len(),
            cols: rows[0].chars().count(),
            cells: rows
                .iter()
                .flat_map(|row| {
                    row.chars().map(|c| match c {
                        '#' => CLUE,
                        '%' => CUTOUT,
                        _ => LETTER,
                    })
                })
                .collect(),
        };
        let e = Evaluation {
            mask: mask.clone(),
            runs: Vec::new(),
            codes: codes.into_iter().flatten().collect(),
            intersections: 0,
            distribution: [0; ANSWER_LENGTH_BUCKETS],
            valid: false,
            rendered_slots: Default::default(),
        };
        assert_eq!(
            topology::verify(&e, &arrows).is_some(),
            case["valid"].as_bool().unwrap(),
            "{}",
            case["name"]
        );
        if case["valid"] == true {
            let assigned = topology::assign(&mask, &arrows).expect("all runs must be retained");
            assert_eq!(assigned.runs.len(), topology::scan(&mask).len());
            assert!(topology::verify(&assigned, &arrows).is_some());
            let mut counts = assigned
                .distribution
                .iter()
                .copied()
                .enumerate()
                .filter(|(_, count)| *count > 0)
                .collect::<std::collections::BTreeMap<_, _>>();
            assert_eq!(quality::supply(&assigned, Some(&counts), None), 0);
            if let Some(missing) = counts.remove(&MAX_ANSWER_LENGTH) {
                assert_eq!(quality::supply(&assigned, Some(&counts), None), missing);
            }
        }
        if case["name"] == "multiple-two-letter-runs" || case["name"] == "overlong-run" {
            assert!(topology::assign(&mask, &arrows).is_none());
            let mut repaired = mask.clone();
            assert!(repair::repair(
                &mut repaired,
                &[],
                &mut Rng(589081236),
                &arrows,
                &control()
            ));
            let assigned = topology::assign(&repaired, &arrows).unwrap();
            assert!(topology::verify(&assigned, &arrows).is_some());
        }
    }
}

#[test]
fn matching_cache_preserves_choices_budgets_and_resource_relabeling() {
    let mut rng = Rng(918273645);
    let ctl = control();
    let mut cache = matching::MatchingCache::default();
    for _ in 0..600 {
        let groups: Vec<_> = (0..1 + rng.int(8))
            .map(|start| {
                let double = rng.next() < 0.5;
                let options = (0..rng.int(5))
                    .map(|code| {
                        let a = rng.int(10);
                        let b = (a + 1 + rng.int(9)) % 10;
                        matching::OptionClue {
                            code: code as u16,
                            resources: (if double { vec![a, b] } else { vec![a] }).into(),
                        }
                    })
                    .collect();
                matching::Group {
                    start,
                    dirs: (if double { vec![6, 8] } else { vec![6] }).into(),
                    options,
                }
            })
            .collect();
        // Monotone relabeling changes global IDs and workspace dimensions but
        // preserves each component's ranked resource graph and option order.
        let shifted: Vec<_> = groups
            .iter()
            .map(|g| matching::Group {
                start: g.start + 100,
                dirs: g.dirs,
                options: g
                    .options
                    .iter()
                    .map(|o| matching::OptionClue {
                        code: o.code + 20,
                        resources: o.resources.iter().map(|r| r * 2 + 1).collect(),
                    })
                    .collect(),
            })
            .collect();
        for require_all in [false, true] {
            for budget in [0, 1, 16, 2048] {
                for (problem, resources) in [(&groups, 10), (&shifted, 21), (&groups, 10)] {
                    let expected =
                        matching::match_groups(problem, resources, budget, require_all, &ctl);
                    let actual = matching::match_groups_cached(
                        problem,
                        resources,
                        budget,
                        require_all,
                        &ctl,
                        Some(&mut cache),
                    );
                    assert_eq!(actual.selected, expected.selected);
                    assert_eq!(actual.choices, expected.choices);
                    assert_eq!(actual.exhaustive, expected.exhaustive);
                }
            }
        }
    }
    assert!(
        cache.hits > 1000,
        "test must exercise reusable conflict components"
    );
}

#[test]
fn compiled_arrow_table_preserves_order_and_first_code_lookup() {
    let fixtures: serde_json::Value =
        serde_json::from_str(include_str!("../../../scripts/fixtures/template-runs.json")).unwrap();
    let source: Vec<Arrow> = serde_json::from_value(fixtures["arrows"].clone()).unwrap();
    let mut with_duplicate = source.clone();
    with_duplicate.push(source[0].clone());
    let table = ArrowTable::from(with_duplicate.clone());
    for code in 0..=256 {
        assert_eq!(
            table
                .get_code(code)
                .map(|a| (a.code, &a.directions, &a.offsets)),
            with_duplicate.iter().find(|a| a.code == code).map(|a| (
                a.code,
                &a.directions,
                &a.offsets
            ))
        );
    }
    for dirs in [
        vec![6],
        vec![8],
        vec![6, 8],
        vec![8, 6],
        vec![2, 6],
        vec![8, 8],
    ] {
        let mask = dirs.iter().fold(0u16, |mask, &d| mask | (1 << d));
        let expected: Vec<_> = with_duplicate
            .iter()
            .filter(|a| a.directions.iter().fold(0u16, |m, &d| m | (1 << d)) == mask)
            .map(|a| a.code)
            .collect();
        assert_eq!(
            table.matching(&dirs).map(|a| a.code).collect::<Vec<_>>(),
            expected
        );
    }
}

#[test]
fn quality_neighbor_ranges_preserve_offset_scan_metrics() {
    let mut rng = Rng(345678901);
    let arrows = ArrowTable::from(vec![Arrow {
        code: 24,
        directions: vec![6],
        offsets: vec![[0, -1]],
        render_directions: vec![6],
    }]);
    for (rows, cols) in [(1, 1), (2, 3), (5, 7), (23, 31), (31, 23), (40, 40)] {
        for _ in 0..100 {
            let mask = Mask {
                rows,
                cols,
                cells: (0..rows * cols)
                    .map(|_| match rng.int(5) {
                        0 | 1 => CLUE,
                        2 => CUTOUT,
                        _ => LETTER,
                    })
                    .collect(),
            };
            let photos: Vec<_> = (0..rows * cols).map(|_| rng.int(8) == 0).collect();
            let is_clue = |i: usize| mask.cells[i] == CLUE && !photos[i];
            let mut clues = 0;
            let mut area = 0;
            let mut isolated = 0;
            for (i, &photo) in photos.iter().enumerate() {
                if photo || mask.cells[i] == CUTOUT {
                    continue;
                }
                area += 1;
                if is_clue(i) {
                    clues += 1;
                    if ![(-1, 0), (1, 0), (0, -1), (0, 1)]
                        .iter()
                        .any(|&(dr, dc)| mask.offset(i, dr, dc).is_some_and(is_clue))
                    {
                        isolated += 1;
                    }
                }
            }
            let density = clues as f64 / area.max(1) as f64;
            let mut repetition: f64 = 0.0;
            for (dr, dc) in [
                (1, 1),
                (1, -1),
                (1, 2),
                (2, 1),
                (1, -2),
                (2, -1),
                (1, 3),
                (3, 1),
            ] {
                let mut pairs = 0;
                let mut matches = 0;
                for i in 0..mask.cells.len() {
                    if let Some(j) = mask.offset(i, dr, dc) {
                        if photos[i]
                            || photos[j]
                            || mask.cells[i] == CUTOUT
                            || mask.cells[j] == CUTOUT
                        {
                            continue;
                        }
                        if is_clue(i) {
                            pairs += 1;
                            if is_clue(j) {
                                matches += 1;
                            }
                        }
                    }
                }
                if pairs >= 4 {
                    repetition = repetition.max(
                        (matches as f64 / pairs as f64 - density).max(0.0)
                            / (1.0 - density).max(0.01),
                    );
                }
            }
            let e = Evaluation {
                mask,
                runs: Vec::new(),
                codes: vec![0; rows * cols],
                intersections: 0,
                distribution: [0; ANSWER_LENGTH_BUCKETS],
                valid: true,
                rendered_slots: Default::default(),
            };
            let actual = quality::with_photos(&e, &[], None, &arrows, &photos);
            assert_eq!(actual.repetition.to_bits(), repetition.to_bits());
            assert_eq!(
                actual.isolated_clue_share.to_bits(),
                (isolated as f64 / clues.max(1) as f64).to_bits()
            );
        }
    }
}

#[test]
fn compact_quality_graph_preserves_bridges_and_duplicate_arrow_codes() {
    let fixtures: serde_json::Value =
        serde_json::from_str(include_str!("../../../scripts/fixtures/template-runs.json")).unwrap();
    let source: Vec<Arrow> = serde_json::from_value(fixtures["arrows"].clone()).unwrap();
    let mut rng = Rng(918273621);
    for (rows, cols) in [(5, 7), (15, 11), (23, 31), (31, 23), (40, 40)] {
        for trial in 0..80 {
            let mut arrows = source.clone();
            // These unusual render lists and repeated code entries are accepted
            // by the wire validator. Preserve their existing scan/`any` behavior.
            for arrow in &mut arrows {
                arrow.render_directions = match rng.int(4) {
                    0 => vec![6, 6],
                    1 => vec![8, 8],
                    2 => vec![6, 8],
                    _ => arrow.render_directions.clone(),
                };
            }
            let mut duplicate = arrows[trial % arrows.len()].clone();
            duplicate.directions = vec![6, 8];
            duplicate.offsets = vec![[0, -1], [-1, 0]];
            arrows.push(duplicate);
            let table = ArrowTable::from(arrows.clone());
            let mask = Mask {
                rows,
                cols,
                cells: (0..rows * cols)
                    .map(|_| match rng.int(6) {
                        0 | 1 => CLUE,
                        2 => CUTOUT,
                        _ => LETTER,
                    })
                    .collect(),
            };
            let codes: Vec<_> = (0..rows * cols)
                .map(|_| {
                    if rng.int(3) == 0 {
                        0
                    } else {
                        arrows[rng.int(arrows.len())].code
                    }
                })
                .collect();
            let e = Evaluation {
                runs: topology::scan(&mask),
                mask,
                codes,
                intersections: 0,
                distribution: [0; ANSWER_LENGTH_BUCKETS],
                valid: true,
                rendered_slots: Default::default(),
            };
            let slots = e.slots(&table);
            let (h, v, _) = topology::memberships(&e.mask, slots);
            let mut graph = vec![Vec::new(); slots.len()];
            for i in 0..e.mask.cells.len() {
                if h[i] != NONE && v[i] != NONE {
                    let (a, b) = (h[i], v[i]);
                    if !graph[a].contains(&b) {
                        graph[a].push(b);
                        graph[b].push(a);
                    }
                }
            }
            // Independently count bridges by removing each edge and checking
            // reachability, rather than repeating the production Tarjan scan.
            let mut bridges = 0;
            for a in 0..graph.len() {
                for &b in graph[a].iter().filter(|&&b| a < b) {
                    let mut seen = vec![false; graph.len()];
                    let mut queue = vec![a];
                    seen[a] = true;
                    let mut at = 0;
                    while at < queue.len() {
                        let node = queue[at];
                        at += 1;
                        for &next in &graph[node] {
                            if (node == a && next == b) || (node == b && next == a) || seen[next] {
                                continue;
                            }
                            seen[next] = true;
                            queue.push(next);
                        }
                    }
                    bridges += usize::from(!seen[b]);
                }
            }
            let expected_doubles = e
                .codes
                .iter()
                .filter(|&&code| {
                    code != 0
                        && arrows
                            .iter()
                            .any(|a| a.code == code && a.directions.len() == 2)
                })
                .count();
            let actual = quality::quality(&e, &[], None, &table);
            assert_eq!(actual.double_arrow_count, expected_doubles);
            assert_eq!(
                actual.bottleneck_share.to_bits(),
                (bridges as f64 / slots.len().saturating_sub(1).max(1) as f64).to_bits()
            );
        }
    }
}

#[test]
fn topology_slot_cache_reuses_runs_and_matches_independent_materialized_scan() {
    let fixtures: serde_json::Value =
        serde_json::from_str(include_str!("../../../scripts/fixtures/template-runs.json")).unwrap();
    let source: Vec<Arrow> = serde_json::from_value(fixtures["arrows"].clone()).unwrap();
    let mut rng = Rng(374839201);
    let mut verified = 0;
    for case in fixtures["cases"].as_array().unwrap() {
        let rows: Vec<String> = serde_json::from_value(case["mask"].clone()).unwrap();
        let mask = Mask {
            rows: rows.len(),
            cols: rows[0].chars().count(),
            cells: rows
                .iter()
                .flat_map(|row| {
                    row.chars().map(|c| match c {
                        '#' => CLUE,
                        '%' => CUTOUT,
                        _ => LETTER,
                    })
                })
                .collect(),
        };
        for _ in 0..100 {
            let mut arrows = source.clone();
            for arrow in &mut arrows {
                arrow.render_directions = match rng.int(6) {
                    0 => vec![],
                    1 => vec![6, 6],
                    2 => vec![8, 8],
                    3 => vec![8, 6, 8],
                    4 => vec![6, 8, 6],
                    _ => arrow.render_directions.clone(),
                };
            }
            // Later duplicate-code rendering must not replace the first entry.
            let mut duplicate = arrows[rng.int(arrows.len())].clone();
            duplicate.render_directions = vec![8, 6, 8, 6];
            arrows.push(duplicate);
            let table = ArrowTable::from(arrows);
            if let Some(e) = topology::assign(&mask, &table) {
                assert_eq!(e.slots(&table), e.scan_slots(&table));
                for slot in e.slots(&table) {
                    assert!(e.runs.iter().any(|run| run == slot));
                }
                verified += 1;
            }
        }
    }
    assert!(
        verified >= 300,
        "must compare all topology-valid fixture variants"
    );
}

#[test]
fn checked_run_lengths_match_full_scans_through_invalid_bases_and_commits() {
    fn compare(index: &topology::RunIndex, mask: &Mask, changed: &[usize]) -> bool {
        let expected = topology::scan(mask);
        assert_eq!(index.runs(mask, changed), expected);
        let valid = expected.iter().all(|run| run.length <= MAX_ANSWER_LENGTH)
            && expected.iter().filter(|run| run.length == 2).count() <= 1;
        assert_eq!(index.checked_runs(mask, changed), valid.then_some(expected));
        valid
    }
    let mut rng = Rng(928374611);
    let mut valid_trials = 0;
    let mut invalid_trials = 0;
    for (rows, cols) in [(5, 7), (23, 31), (31, 23), (40, 40)] {
        for random in [false, true] {
            let mut mask = Mask {
                rows,
                cols,
                cells: (0..rows * cols)
                    .map(|i| {
                        if random {
                            match rng.int(5) {
                                0 => CLUE,
                                1 => CUTOUT,
                                _ => LETTER,
                            }
                        } else if i / cols % 6 == 5 || i % cols % 6 == 5 {
                            CLUE
                        } else {
                            LETTER
                        }
                    })
                    .collect(),
            };
            let mut index = topology::RunIndex::new(&mask);
            if !random {
                for i in 0..mask.cells.len() {
                    if i / cols % 6 == 5 && i % cols % 6 == 5 {
                        // A separator intersection becomes a singleton, leaving
                        // all mandatory word lengths valid but changing a cell.
                        mask.flip(i);
                        assert!(compare(&index, &mask, &[i]));
                        valid_trials += 1;
                        mask.flip(i);
                    }
                }
            }
            for trial in 0..150 {
                compare(&index, &mask, &[]);
                let mut changed: Vec<_> = (0..1 + rng.int(6))
                    .map(|_| rng.int(mask.cells.len()))
                    .collect();
                if trial % 7 == 0 {
                    // A repeated changed ID may cancel the actual cell flip.
                    changed.push(changed[0]);
                }
                let previous = mask.cells.clone();
                for &i in &changed {
                    mask.flip(i);
                }
                if compare(&index, &mask, &changed) {
                    valid_trials += 1;
                } else {
                    invalid_trials += 1;
                }
                if trial % 3 == 1 {
                    index.commit(&mask, &changed);
                } else {
                    mask.cells = previous;
                }
            }
        }
    }
    assert!(valid_trials > 20, "must compare successful length gates");
    assert!(invalid_trials > 100, "must compare exact length rejections");
}

#[test]
fn row_bitset_repetition_counts_match_scalar_offsets_for_every_supported_width() {
    let mut rng = Rng(245718369);
    for rows in [1, 2, 3, 5, 23, 31, 40] {
        for cols in 1..=40 {
            for _ in 0..5 {
                let mut active = vec![false; rows * cols];
                let mut clues = vec![false; rows * cols];
                let mut active_rows = vec![0u64; rows];
                let mut clue_rows = vec![0u64; rows];
                for (r, (active_row, clue_row)) in
                    active_rows.iter_mut().zip(&mut clue_rows).enumerate()
                {
                    for c in 0..cols {
                        let i = r * cols + c;
                        // Inactive cells represent both cutouts and photos.
                        active[i] = rng.int(5) != 0;
                        clues[i] = active[i] && rng.int(3) == 0;
                        if active[i] {
                            *active_row |= 1u64 << c;
                        }
                        if clues[i] {
                            *clue_row |= 1u64 << c;
                        }
                    }
                }
                for (dr, dc) in [
                    (1, 1),
                    (1, -1),
                    (1, 2),
                    (2, 1),
                    (1, -2),
                    (2, -1),
                    (1, 3),
                    (3, 1),
                ] {
                    let mut pairs = 0;
                    let mut matches = 0;
                    for r in 0..rows {
                        for c in 0..cols {
                            let next_r = r + dr;
                            let next_c = c as isize + dc;
                            if next_r >= rows || next_c < 0 || next_c >= cols as isize {
                                continue;
                            }
                            let (i, j) = (r * cols + c, next_r * cols + next_c as usize);
                            if clues[i] && active[j] {
                                pairs += 1;
                                matches += usize::from(clues[j]);
                            }
                        }
                    }
                    assert_eq!(
                        quality::repetition_counts(&clue_rows, &active_rows, dr, dc),
                        (pairs, matches)
                    );
                }
            }
        }
    }
}

#[test]
fn row_bitset_isolation_matches_scalar_neighbors_without_row_wrapping() {
    let mut rng = Rng(824719365);
    for rows in [1, 2, 23, 40] {
        for cols in 1..=40 {
            for _ in 0..5 {
                let clues: Vec<_> = (0..rows * cols).map(|_| rng.int(3) == 0).collect();
                let mut clue_rows = vec![0u64; rows];
                let mut expected = 0;
                for (r, clue_row) in clue_rows.iter_mut().enumerate() {
                    for c in 0..cols {
                        let i = r * cols + c;
                        if !clues[i] {
                            continue;
                        }
                        *clue_row |= 1u64 << c;
                        if !(r > 0 && clues[i - cols]
                            || r + 1 < rows && clues[i + cols]
                            || c > 0 && clues[i - 1]
                            || c + 1 < cols && clues[i + 1])
                        {
                            expected += 1;
                        }
                    }
                }
                assert_eq!(quality::isolated_clues(&clue_rows), expected);
            }
        }
    }
}

#[test]
fn arrow_neighborhood_lookup_matches_direct_offsets_in_wire_order() {
    let offsets: Vec<_> = (-1..=1)
        .flat_map(|r| (-1..=1).map(move |c| [r, c]))
        .collect();
    let mut entries = Vec::new();
    for &offset in &offsets {
        for dir in [2, 6, 8] {
            entries.push(Arrow {
                code: (entries.len() + 1) as u16,
                directions: vec![dir],
                offsets: vec![offset],
                render_directions: vec![dir],
            });
        }
        for &second in &offsets {
            entries.push(Arrow {
                code: (entries.len() + 1) as u16,
                directions: vec![8, 6],
                offsets: vec![offset, second],
                render_directions: vec![8, 6],
            });
        }
    }
    let table: ArrowTable = entries.into();
    let lookup = table.neighbors();
    for bits in 0..512 {
        let mask = Mask {
            rows: 3,
            cols: 3,
            cells: (0..9)
                .map(|i| if bits & (1 << i) != 0 { CLUE } else { LETTER })
                .collect(),
        };
        assert_eq!(ClueRows::new(&mask).neighborhood(1, 1), bits);
        for (directions, dir_mask) in [
            (&[6][..], 2),
            (&[8][..], 4),
            (&[2][..], 1),
            (&[6, 8][..], 6),
            (&[2, 8][..], 5),
        ] {
            let expected: Vec<_> = topology::matching_arrows(&table, directions)
                .filter(|a| topology::fits(&mask, 4, a))
                .map(|a| a.code)
                .collect();
            let actual: Vec<_> = lookup.get(dir_mask, bits).iter().map(|a| a.code).collect();
            assert_eq!(actual, expected);
        }
    }
    for width in 5..=40 {
        let mask = Mask {
            rows: 5,
            cols: width,
            cells: (0..width * 5)
                .map(|i| [CLUE, LETTER, CUTOUT, CLUE, LETTER][(i * 7 + width) % 5])
                .collect(),
        };
        let rows = ClueRows::new(&mask);
        for i in 0..mask.cells.len() {
            let expected = offsets.iter().enumerate().fold(0, |v, (bit, p)| {
                v | (usize::from(
                    mask.offset(i, p[0], p[1])
                        .is_some_and(|n| mask.cells[n] == CLUE),
                ) << bit)
            });
            assert_eq!(rows.neighborhood(i / width, i % width), expected);
        }
    }
}
