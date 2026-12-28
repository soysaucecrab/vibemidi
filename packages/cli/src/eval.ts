// Evaluates key and chord analysis against POP909-CL (https://github.com/AndyWeasley2004/POP909-CL-Dataset, MIT):
// type-1 MIDI files whose track 0 carries key signatures and a marker per chord ("C#:m7/E", "N"), with the
// human-annotated chords also spelled out on a track named CHORDS, which analysis must not see.

import {
    chordFamily,
    detectChords,
    detectSongKey,
    dominantInSpan,
    keyName,
    keySignatureTonic,
    PITCH_NAMES,
    QUARTER,
    type AnalysisNote,
    type Key,
    type MidiFile,
} from "@vibemidi/music-core"

const NAME_TO_PC: Readonly<Record<string, number>> = {
    C: 0, "B#": 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, Fb: 4, F: 5, "E#": 5, "F#": 6, Gb: 6,
    G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11, Cb: 11,
}

export type TruthChord = { readonly root: number; readonly quality: string; readonly bass: number; readonly label: string }

/** "C#:m7/E" -> root 1, quality "m7", bass 4. "N" and anything unreadable -> null. */
export const parseChordLabel = (label: string): TruthChord | null => {
    const match = /^([A-G][#b]?):([^/]+)(?:\/([A-G][#b]?))?$/.exec(label.trim())
    if (match === null) {return null}
    const root = NAME_TO_PC[match[1] as string]
    const bass = match[3] === undefined ? root : NAME_TO_PC[match[3]]
    if (root === undefined || bass === undefined) {return null}
    return { root, quality: match[2] as string, bass, label }
}

export type PieceResult = {
    readonly name: string
    readonly keyTruth: string
    readonly keyFound: string
    readonly keyCorrect: boolean
    /** Same tonic, or relative major/minor, or a fifth away: the usual near misses */
    readonly keyRelated: boolean
    /** Same key signature: the key or its relative major/minor (a MIDI key signature has the same accidentals for both) */
    readonly keySignatureCorrect: boolean
    /** Bars with a chord in the answer */
    readonly bars: number
    readonly barsRootCorrect: number
    /** Bars whose answer is a major or minor family chord (MIREX "majmin" style); the others are reported apart */
    readonly majMinBars: number
    readonly barsMajMinCorrect: number
    /** Bars whose answer is sus, diminished or augmented, and how many of those matched root and family */
    readonly otherBars: number
    readonly otherCorrect: number
    /** A few wrong bars for a quick look: bar number, truth, found */
    readonly misses: readonly { readonly bar: number; readonly truth: string; readonly found: string }[]
}

const related = (a: Key, b: Key): boolean => {
    if (a.tonic === b.tonic) {return true}
    const relative = (k: Key) => k.mode === "major" ? { tonic: (k.tonic + 9) % 12, mode: "minor" } : { tonic: (k.tonic + 3) % 12, mode: "major" }
    const r = relative(a)
    if (r.tonic === b.tonic && r.mode === b.mode) {return true}
    return a.mode === b.mode && ((a.tonic + 7) % 12 === b.tonic || (b.tonic + 7) % 12 === a.tonic)
}

const sameSignature = (a: Key, b: Key): boolean => {
    const major = (k: Key) => k.mode === "major" ? k.tonic : (k.tonic + 3) % 12
    return major(a) === major(b)
}

/** Bar starts in PPQN from the file's time signatures, up to `end`. */
const barStarts = (file: MidiFile, end: number): number[] => {
    const scale = QUARTER / file.ppq
    const changes = [...file.timeSignatures].sort((a, b) => a.tick - b.tick)
        .map(t => ({ at: t.tick * scale, length: QUARTER * 4 * t.numerator / t.denominator }))
    if (changes.length === 0 || (changes[0]?.at ?? 0) > 0) {changes.unshift({ at: 0, length: QUARTER * 4 })}
    const starts: number[] = []
    let position = 0
    let index = 0
    while (position < end) {
        while (index + 1 < changes.length && (changes[index + 1]?.at ?? Infinity) <= position) {index++}
        starts.push(position)
        position += changes[index]?.length ?? QUARTER * 4
    }
    return starts
}

export const evaluatePiece = (name: string, file: MidiFile): PieceResult | null => {
    const scale = QUARTER / file.ppq
    const hidden = new Set(file.trackNames.flatMap((n, i) => n.trim().toUpperCase() === "CHORDS" ? [i] : []))
    const notes: AnalysisNote[] = file.notes.filter(n => !hidden.has(n.track))
        .map(n => ({ start: n.start * scale, duration: n.duration * scale, pitch: n.pitch, velocity: n.velocity }))
    const firstKey = [...file.keySignatures].sort((a, b) => a.tick - b.tick)[0]
    if (notes.length === 0 || firstKey === undefined) {return null}
    const truthKey: Key = { tonic: keySignatureTonic(firstKey.sharps, firstKey.minor), mode: firstKey.minor ? "minor" : "major" }
    const end = Math.max(...notes.map(n => n.start + n.duration))
    const found = detectSongKey(notes)
    if (found === null) {return null}
    const markers = [...file.markers].sort((a, b) => a.tick - b.tick)
    const truthSegments = markers.map((m, i) => ({
        from: m.tick * scale,
        to: (markers[i + 1]?.tick ?? end / scale) * scale,
        chord: parseChordLabel(m.text),
    }))
    const detected = detectChords(notes, 0, end, { key: found })
    let bars = 0, rootOk = 0, majMinBars = 0, majMinOk = 0, otherBars = 0, otherOk = 0
    const misses: { bar: number; truth: string; found: string }[] = []
    const starts = barStarts(file, end)
    starts.forEach((start, i) => {
        const stop = starts[i + 1] ?? end
        const truth = dominantInSpan(truthSegments, start, stop)?.chord ?? null
        const guess = dominantInSpan(detected, start, stop)
        if (truth === null || guess === null) {return}
        bars++
        const family = chordFamily(truth.quality)
        const sameRoot = truth.root === guess.root
        const match = sameRoot && family === chordFamily(guess.quality)
        if (sameRoot) {rootOk++}
        if (family === "maj" || family === "min") {
            majMinBars++
            if (match) {majMinOk++}
        } else {
            otherBars++
            if (match) {otherOk++}
        }
        if (!match && misses.length < 8) {
            misses.push({ bar: i + 1, truth: truth.label, found: `${PITCH_NAMES[guess.root]}:${guess.quality}` })
        }
    })
    return {
        name,
        keyTruth: keyName(truthKey),
        keyFound: keyName(found),
        keyCorrect: truthKey.tonic === found.tonic && truthKey.mode === found.mode,
        keyRelated: related(truthKey, found),
        keySignatureCorrect: sameSignature(truthKey, found),
        bars,
        barsRootCorrect: rootOk,
        majMinBars,
        barsMajMinCorrect: majMinOk,
        otherBars,
        otherCorrect: otherOk,
        misses,
    }
}

export type EvalSummary = {
    readonly pieces: number
    readonly keyAccuracy: number
    readonly keyRelatedAccuracy: number
    readonly keySignatureAccuracy: number
    readonly bars: number
    readonly chordRootAccuracy: number
    readonly chordMajMinAccuracy: number
    /** sus, diminished and augmented bars: root and family */
    readonly chordOtherAccuracy: number
}

export const summarize = (results: readonly PieceResult[]): EvalSummary => {
    const bars = results.reduce((s, r) => s + r.bars, 0)
    const ratio = (n: number, d: number) => d === 0 ? 0 : Math.round(1000 * n / d) / 1000
    return {
        pieces: results.length,
        keyAccuracy: ratio(results.filter(r => r.keyCorrect).length, results.length),
        keyRelatedAccuracy: ratio(results.filter(r => r.keyRelated).length, results.length),
        keySignatureAccuracy: ratio(results.filter(r => r.keySignatureCorrect).length, results.length),
        bars,
        chordRootAccuracy: ratio(results.reduce((s, r) => s + r.barsRootCorrect, 0), bars),
        chordMajMinAccuracy: ratio(results.reduce((s, r) => s + r.barsMajMinCorrect, 0), results.reduce((s, r) => s + r.majMinBars, 0)),
        chordOtherAccuracy: ratio(results.reduce((s, r) => s + r.otherCorrect, 0), results.reduce((s, r) => s + r.otherBars, 0)),
    }
}

/** `count` items spread evenly over a sorted list, so the sample does not depend on file order quirks. */
export const spread = <T>(items: readonly T[], count: number): T[] => {
    if (count >= items.length) {return [...items]}
    if (count <= 1) {return items.slice(0, Math.max(0, count))}
    return Array.from({ length: count }, (_, i) => items[Math.round(i * (items.length - 1) / (count - 1))] as T)
}

/** The test set is a fixed spread of 20 pieces; "dev" draws from everything else, for tuning without peeking. */
export const TEST_SIZE = 20

export const pickSet = (files: readonly string[], set: "test" | "dev", count: number): string[] => {
    const test = spread(files, TEST_SIZE)
    if (set === "test") {return test}
    const excluded = new Set(test)
    return spread(files.filter(f => !excluded.has(f)), count)
}

export type EvalOptions = {
    readonly dir: string
    readonly count: number
    readonly set: "test" | "dev"
    readonly out: (line: string) => void
    readonly err: (line: string) => void
}

/** Reads every .mid in `dir` (sorted), evaluates an even spread of `count` of them, and prints the results. */
export const runEvalAnalysis = async (options: EvalOptions): Promise<EvalSummary> => {
    const { readdir, readFile } = await import("node:fs/promises")
    const { join } = await import("node:path")
    const { parseMidi } = await import("@vibemidi/music-core")
    const files = (await readdir(options.dir)).filter(f => f.toLowerCase().endsWith(".mid")).sort()
    if (files.length === 0) {throw new Error(`No .mid files in ${options.dir}`)}
    const results: PieceResult[] = []
    for (const name of pickSet(files, options.set, options.count)) {
        const result = evaluatePiece(name, parseMidi(new Uint8Array(await readFile(join(options.dir, name)))))
        if (result === null) {
            options.err(`skip ${name}: no notes or no key signature`)
            continue
        }
        results.push(result)
        const pct = (n: number, d: number) => `${Math.round(100 * n / Math.max(1, d))}%`
        options.err(`${name.padEnd(10)} key ${result.keyTruth.padEnd(4)} -> ${result.keyFound.padEnd(4)} ${result.keyCorrect ? "ok  " : result.keyRelated ? "near" : "MISS"}`
            + `  majmin ${result.barsMajMinCorrect}/${result.majMinBars} (${pct(result.barsMajMinCorrect, result.majMinBars)}), root ${pct(result.barsRootCorrect, result.bars)}`
            + `, sus/dim/aug ${result.otherCorrect}/${result.otherBars}`)
    }
    const summary = summarize(results)
    options.out(JSON.stringify({ summary, results }, null, 2))
    const p = (x: number) => `${(100 * x).toFixed(1)}%`
    options.err(`\n${options.set} set: key ${p(summary.keyAccuracy)}, key signature ${p(summary.keySignatureAccuracy)} (near misses included ${p(summary.keyRelatedAccuracy)}), `
        + `bar chords majmin ${p(summary.chordMajMinAccuracy)}, root ${p(summary.chordRootAccuracy)}, sus/dim/aug ${p(summary.chordOtherAccuracy)} `
        + `over ${summary.bars} bars in ${summary.pieces} pieces`)
    return summary
}
