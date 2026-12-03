type CutoutSection = { row: number; col: number; rows: readonly string[] };

function rectangle(
	row: number,
	col: number,
	height: number,
	width: number,
): CutoutSection {
	return { row, col, rows: Array<string>(height).fill("%".repeat(width)) };
}

export const LEGACY_CUTOUT_PRESETS = [
	"none",
	"corner",
	"opposite-corners",
	"edge-bite",
	"opposite-edge-bites",
	"stepped-corner",
	"center-window",
] as const;

// Coordinates are zero-based within the original width × height, without mirroring.
// Legacy FSH uses the same byte for clues, photos and cutouts. These are the
// edge-connected voids after excluding clue layouts and detected photo areas.
export const SOURCE_CUTOUTS = [
	{
		id: "source-11x15-bottom-strip",
		rowCount: 15,
		colCount: 11,
		// 1000/12 2026/18.fsh
		sections: [rectangle(14, 5, 1, 6)],
	},
	{
		id: "source-11x15-opposite-corners",
		rowCount: 15,
		colCount: 11,
		// 1000/12 2026/10.fsh
		sections: [rectangle(0, 0, 3, 3), rectangle(12, 8, 3, 3)],
	},
	{
		id: "source-11x15-bottom-corner",
		rowCount: 15,
		colCount: 11,
		// 1000/18 2026/10.fsh
		sections: [rectangle(12, 8, 3, 3)],
	},
	{
		id: "source-14x19-top-corner",
		rowCount: 19,
		colCount: 14,
		// тещины/10/10.fsh
		sections: [rectangle(0, 0, 8, 8)],
	},
	{
		id: "source-14x19-bottom-corner",
		rowCount: 19,
		colCount: 14,
		// тещины/7/32.fsh
		sections: [rectangle(17, 8, 2, 6)],
	},
	{
		id: "source-21x19-bottom-corner",
		rowCount: 19,
		colCount: 21,
		// тещины/9/36 (2).fsh
		sections: [rectangle(17, 15, 2, 6)],
	},
	{
		id: "source-23x31-stepped-corner",
		rowCount: 31,
		colCount: 23,
		// shablons_23x31/44459.fsh
		sections: [{ row: 0, col: 0, rows: ["%%%%", "%%%."] }],
	},
	{
		id: "source-33x33-diagonal",
		rowCount: 33,
		colCount: 33,
		// 01/25_елки.fsh and 11/25_елки.fsh
		sections: [
			{
				row: 0,
				col: 0,
				rows: [
					"%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%",
					"%%%%%%%%%%%%..%%%%%%%%%%%%%%%%%%%",
					"%%%%%%%%%%%.....%%%%%%%%%%%%%%%%%",
					"%%%%%%%%%%.......%%%%%%%%%%%%%%%%",
					"%%%%%%%%%.........%%%%%%%%%%%%%%%",
					"%%%%%%%%...........%%%%%%%%%%%%%%",
					"%%%%%%%%%...........%%%%%%%%%%%%%",
					"%%%%%%%..............%%%%%%%%%%%%",
					"%%%%%%................%%%%%%%%%%%",
					"%%%%...................%%%%%%%%%%",
					"%%%.....................%%%%%%%%%",
					"%%.......................%%%%%%%%",
					"%.........................%%%%%%%",
					"%..........................%%%%%%",
					"%...........................%%%%%",
					"%%...........................%%%%",
					"%%%...........................%%%",
					"%%%%............................%",
					"%%%%%...........................%",
					"%%%%%%.........................%%",
					"%%%%%%%.......................%%%",
					"%%%%%%%%.....................%%%%",
					"%%%%%%%%%......................%%",
					"%%%%%%%%%%.....................%%",
					"%%%%%%%%%%%...............%....%%",
					"%%%%%%%%%%%%.............%%....%%",
					"%%%%%%%%%%%%%...........%%%%%%%%%",
					"%%%%%%%%%%%%%%............%%%%%%%",
					"%%%%%%%%%%%%%%%...........%%%%%%%",
					"%%%%%%%%%%%%%%%%.....%....%%%%%%%",
					"%%%%%%%%%%%%%%%%....%%....%%%%%%%",
					"%%%%%%%%%%%%%%%%%%.%%%%%%%%%%%%%%",
					"%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%",
				],
			},
		],
	},
] as const;

export type SourceCutout = (typeof SOURCE_CUTOUTS)[number];

export const CUTOUT_PRESETS = [
	...LEGACY_CUTOUT_PRESETS,
	...SOURCE_CUTOUTS.map(({ id }) => id),
] as const;
export type CutoutPresetId = (typeof CUTOUT_PRESETS)[number];

export function getSourceCutout(id: string): SourceCutout | undefined {
	return SOURCE_CUTOUTS.find((cutout) => cutout.id === id);
}

export function matchesSourceCutoutSize(
	id: string,
	rows: number,
	cols: number,
): boolean {
	const source = getSourceCutout(id);
	return !source || (source.rowCount === rows && source.colCount === cols);
}

export function sourceCutoutRuns(
	mask: SourceCutout,
): Array<[row: number, col: number, width: number]> {
	return mask.sections.flatMap((section) =>
		section.rows.flatMap((row, r) =>
			Array.from(row.matchAll(/%+/gu), (run): [number, number, number] => [
				section.row + r,
				section.col + run.index,
				run[0].length,
			]),
		),
	);
}

export function sourceCutoutCells(
	mask: SourceCutout,
): Array<[row: number, col: number]> {
	return sourceCutoutRuns(mask).flatMap(([row, col, width]) =>
		Array.from({ length: width }, (_, offset): [number, number] => [
			row,
			col + offset,
		]),
	);
}
