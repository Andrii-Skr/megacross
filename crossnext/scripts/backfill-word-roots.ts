import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { config } from "dotenv";
import { Client } from "pg";
import { z } from "zod";
import { resolveDatabaseUrl } from "../lib/resolveDatabaseUrl";
import { normalizeWordTextForLang } from "../lib/word-normalize";

const lemmas = {
  name: "RuMorphs-Lemmas",
  url: "https://github.com/cmc-msu-ai/NLPDatasets/releases/download/v0.2/RuMorphs-Lemmas.txt",
  sha256: "1ac873726ee6197068d2945890160ea752db5680192a9ac4a467af20d806afd0",
};
const crossLexica = {
  name: "CrossLexica",
  url: "https://github.com/alesapin/RussianMorphParsing/blob/0a5bfd4304470574f8f4e255015e4e7079b05d7c/data/cross_lexica.txt",
  sha256: "fe2803ebd5c5d83f4efc2d7470dec28b3ff11ad0d8fe67516af377a5604c61a8",
};
const wiktionary = {
  name: "Wiktionary with printed dictionary citations",
  url: "https://dumps.wikimedia.org/ruwiktionary/20261101/",
  sha256: "ff542e49dc6a568bce4f1a3da25e7cb5dc5c0a5c713f298576f1ddef2e5a8545",
};
const kuznetsova = {
  name: "Kuznetsova and Efremova",
  url: "https://github.com/tabidots/ru_roots/blob/c67848064b9d64810765ee6dc7cc5417b0228fda/lemmas_to_roots.tsv",
  sha256: "ba956349c3d1fc72239971fc14f6ed975c3d137b5979703455050fe00cc12358",
};
const kuznetsovaAppendix = {
  name: "Kuznetsova and Efremova appendix",
  url: "https://github.com/tabidots/ru_roots/blob/c67848064b9d64810765ee6dc7cc5417b0228fda/root_groups.txt",
  sha256: "180fe6a97fe66a32980621bef7b82208f4d1b192e1d987d476397fe55fa1e676",
};
const morphemeTags = new Set(["PREF", "ROOT", "SUFF", "END", "POSTFIX", "LINK", "HYPH"]);
const wikiRowSchema = z.object({
  id: z.string().regex(/^[1-9][0-9]*$/u),
  headword: z.string().min(1),
  word_text: z.string().min(1),
  lang: z.literal("ru"),
  roots: z.array(z.string().regex(/^[а-яё]+$/u)).min(1),
  dictionary: z.array(z.string().min(1)).min(1),
  source: z.string().regex(/^https:\/\/ru\.wiktionary\.org\/wiki\/Special:PermanentLink\/[1-9][0-9]*$/u),
});

type Entry = { roots: string[]; source: string };
type Index = Map<string, Map<string, Entry>>;
type DictionaryIndex = { exact: Index; normalized: Index; name: string; reviewedSpellings?: Index };
type Word = { id: string; word_text: string; lang_id: number; roots: string[] };

function exactSpelling(word: string) {
  return word.normalize("NFC").toLowerCase();
}

function lookupSpelling(word: string) {
  return normalizeWordTextForLang(exactSpelling(word), "ru");
}

function addEntry(index: Index, key: string, entry: Entry) {
  const entries = index.get(key) ?? new Map<string, Entry>();
  const rootKey = JSON.stringify(entry.roots);
  if (!entries.has(rootKey)) entries.set(rootKey, entry);
  index.set(key, entries);
}

async function readPinnedLines(file: string, dictionary: typeof lemmas) {
  const data = await readFile(file);
  if (createHash("sha256").update(data).digest("hex") !== dictionary.sha256) {
    throw new Error(`${dictionary.name} file does not match the pinned release.`);
  }
  return data.toString("utf8").trimEnd().split(/\r?\n/u);
}

async function readTaggedDictionary(file: string, dictionary: typeof lemmas): Promise<DictionaryIndex> {
  const exact: Index = new Map();
  const normalized: Index = new Map();
  const lines = await readPinnedLines(file, dictionary);
  for (const [index, line] of lines.entries()) {
    const [word, analysis, ...extra] = line.split("\t");
    if (!word || !analysis || extra.length) throw new Error(`Invalid TSV row ${index + 1}.`);
    const segments = analysis.split("/").map((morpheme) => {
      const [text, tag, ...rest] = morpheme.split(":");
      if (!text || !morphemeTags.has(tag) || rest.length) throw new Error(`Invalid morpheme on row ${index + 1}.`);
      return { text, tag };
    });
    if (segments.map(({ text }) => text).join("") !== word) {
      throw new Error(`Morphemes do not reconstruct the headword on row ${index + 1}.`);
    }
    const entry = {
      roots: segments.filter(({ tag }) => tag === "ROOT").map(({ text }) => text),
      source: `${dictionary.url}#L${index + 1}`,
    };
    addEntry(exact, exactSpelling(word), entry);
    addEntry(normalized, lookupSpelling(word), entry);
  }
  return { exact, normalized, name: dictionary.name };
}

async function readKuznetsova(file: string, appendixFile: string): Promise<DictionaryIndex> {
  const [lines, appendix] = await Promise.all([
    readPinnedLines(file, kuznetsova),
    readPinnedLines(appendixFile, kuznetsovaAppendix),
  ]);
  const rootCodes = new Set(appendix.flatMap((line) => line.split(/\/| → /u).map((part) => part.trim())));
  const exact: Index = new Map();
  const normalized: Index = new Map();
  for (const [index, line] of lines.entries()) {
    const [title, rootCode, ...extra] = line.split("\t");
    if (!title || !rootCode || extra.length) throw new Error(`Invalid index row ${index + 1}.`);
    const word = exactSpelling(title.split(/ [([]/u, 1)[0]).replaceAll("\u0301", "");
    const root = rootCode.match(/^([а-яё]+)[¹²³⁴⁵⁶]?$/u)?.[1];
    // The appendix checks the transcribed code. The index supplies the actual form of the root.
    const roots = root && rootCodes.has(rootCode) && word.includes(root) ? [root] : [];
    const entry = { roots, source: `${kuznetsova.url}#L${index + 1}` };
    for (const [map, key] of [
      [exact, word],
      [normalized, lookupSpelling(word)],
    ] as const) {
      if (map.has(key)) map.set(key, new Map());
      else addEntry(map, key, entry);
    }
  }
  return { exact, normalized, name: kuznetsova.name };
}

async function readWiktionary(file: string): Promise<DictionaryIndex> {
  const exact: Index = new Map();
  const reviewedSpellings: Index = new Map();
  // This snapshot was verified against the Russian morphology templates and their direct print citations.
  for (const line of await readPinnedLines(file, wiktionary)) {
    const { id, word_text, headword, roots, source } = wikiRowSchema.parse(JSON.parse(line));
    const word = exactSpelling(word_text);
    if (word === exactSpelling(headword)) {
      addEntry(exact, word, { roots, source });
    } else {
      if (lookupSpelling(word) !== lookupSpelling(headword)) {
        throw new Error(`Wiktionary headword mismatch for ${word_text}.`);
      }
      // The definitions of this particular database row disambiguate the source spelling.
      addEntry(reviewedSpellings, `${id}/${word}`, { roots, source });
    }
  }
  return { exact, normalized: exact, reviewedSpellings, name: wiktionary.name };
}

function findEntries(indices: DictionaryIndex[], id: string, word: string) {
  const exact = exactSpelling(word);
  const normalized = lookupSpelling(word);
  // In the legacy Russian dictionary both ё/е and й/и may already have been folded.
  for (const dictionary of indices) {
    const candidates =
      dictionary.reviewedSpellings?.get(`${id}/${exact}`) ??
      (exact === normalized ? dictionary.normalized.get(normalized) : dictionary.exact.get(exact));
    if (candidates) return { candidates, source: dictionary.name };
  }
  return { candidates: undefined, source: "" };
}

async function main() {
  const { values } = parseArgs({
    options: {
      lemmas: { type: "string" },
      "cross-lexica": { type: "string" },
      wiktionary: { type: "string" },
      kuznetsova: { type: "string" },
      "kuznetsova-appendix": { type: "string" },
      "skip-word": { type: "string", multiple: true },
      unmatched: { type: "string" },
      apply: { type: "boolean" },
    },
  });
  if (!values.lemmas) {
    throw new Error(
      `Usage: pnpm exec tsx scripts/backfill-word-roots.ts --lemmas <RuMorphs-Lemmas.txt> [--cross-lexica <cross_lexica.txt>] [--wiktionary <reviewed.jsonl>] [--kuznetsova <lemmas_to_roots.tsv> --kuznetsova-appendix <root_groups.txt>] [--skip-word <word>] [--unmatched <file>] [--apply]\n${lemmas.url}\n${crossLexica.url}\n${wiktionary.url}\n${kuznetsova.url}\n${kuznetsovaAppendix.url}`,
    );
  }
  if (Boolean(values.kuznetsova) !== Boolean(values["kuznetsova-appendix"])) {
    throw new Error("Kuznetsova and Efremova require both the index and its appendix.");
  }
  const dictionaries = await Promise.all([
    readTaggedDictionary(values.lemmas, lemmas),
    values["cross-lexica"] ? readTaggedDictionary(values["cross-lexica"], crossLexica) : undefined,
    values.wiktionary ? readWiktionary(values.wiktionary) : undefined,
    values.kuznetsova && values["kuznetsova-appendix"]
      ? readKuznetsova(values.kuznetsova, values["kuznetsova-appendix"])
      : undefined,
  ]);
  const indices = dictionaries.filter((dictionary) => dictionary !== undefined);
  const skippedWords = new Set(values["skip-word"]?.map(exactSpelling));
  config({ path: [".env.local", ".env"], quiet: true });
  const connectionString = resolveDatabaseUrl();
  if (!connectionString) throw new Error("Set DATABASE_URL or DATABASE_URL_DEV.");
  const db = new Client({ connectionString });
  await db.connect();
  try {
    const { rows } = await db.query<Word>(`
      SELECT w.id::text, w.word_text, w."langId" AS lang_id, w.roots
      FROM word_v w JOIN language l ON l.id = w."langId"
      WHERE l.code = 'ru'
      ORDER BY w.id
    `);
    const pending: { id: string; word_text: string; lang_id: number; roots: string[]; source: string }[] = [];
    const unmatched: { id: string; word_text: string; reason: string }[] = [];
    const verifiedBySource = new Map<string, number>();
    let alreadyFilled = 0;
    for (const { id, word_text, lang_id, roots } of rows) {
      if (roots.length) {
        alreadyFilled += 1;
        continue;
      }
      if (skippedWords.has(exactSpelling(word_text))) {
        unmatched.push({ id, word_text, reason: "ambiguous_word" });
        continue;
      }
      const { candidates, source } = findEntries(indices, id, word_text);
      const entry = candidates?.size === 1 ? candidates.values().next().value : undefined;
      if (entry?.roots.length) {
        pending.push({ id, word_text, lang_id, ...entry });
        verifiedBySource.set(source, (verifiedBySource.get(source) ?? 0) + 1);
        continue;
      }
      const reason = !candidates ? "entry_missing" : candidates.size !== 1 ? "conflicting_roots" : "no_marked_root";
      unmatched.push({ id, word_text, reason });
    }
    if (values.unmatched) {
      const output = unmatched.map((entry) => JSON.stringify(entry)).join("\n");
      await writeFile(values.unmatched, output ? `${output}\n` : "", { flag: "wx", mode: 0o600 });
    }

    let updated = 0;
    if (values.apply && pending.length) {
      const result = await db.query(
        `
          UPDATE word_v AS w
          SET roots = reviewed.roots, root_source = reviewed.source
          FROM jsonb_to_recordset($1::jsonb)
              AS reviewed(id bigint, word_text text, lang_id int, roots text[], source text)
          WHERE w.id = reviewed.id
            AND w.word_text = reviewed.word_text
            AND w."langId" = reviewed.lang_id
            AND cardinality(w.roots) = 0
        `,
        [JSON.stringify(pending)],
      );
      updated = result.rowCount ?? 0;
    }
    console.log(
      JSON.stringify({
        russianWords: rows.length,
        alreadyFilled,
        verified: pending.length,
        verifiedBySource: Object.fromEntries(verifiedBySource),
        unmatched: unmatched.length,
        updated,
        skippedAfterScan: values.apply ? pending.length - updated : 0,
      }),
    );
  } finally {
    await db.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
