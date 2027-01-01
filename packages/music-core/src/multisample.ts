// Multi-sample instruments: recorded notes named by pitch, velocity layer and round-robin take ("Upright1_Sus_C4_vl2_rr1"),
// laid out over the keyboard as Sampler zones. Families are data; the octave of a family's names is measured, not
// assumed (sources number octaves differently), and kept in `octaveShift`.

export type SampleInfo = { readonly uuid: string; readonly name: string; readonly duration: number; readonly sampleRate?: number }

export type MultisampleFamily = {
    readonly ko: string
    readonly en: string
    /** Matches a sample name; named groups: note (e.g. "A#3"), optional vel (layer) and rr (take) */
    readonly match: string
    /** Added to the octave in the names to get MIDI octaves (C4 = 60), from a pitch measurement: the stock families name middle C "C3" (findings, 2026-12-29) */
    readonly octaveShift: number
    /** Velocity layers from soft to loud, when the names use words (p, mf, f) instead of numbers */
    readonly layers?: readonly string[]
    readonly amp: { readonly attack: number; readonly release: number }
    /** Keys beyond the lowest and highest sample that still play, stretched */
    readonly stretch: number
    readonly volume: number
    /** Notes that sound at once (the Sampler's default is 16) */
    readonly voices?: number
    /** Sustain loop in seconds of the imported sample, for notes longer than the recording */
    readonly loop?: { readonly start: number; readonly end: number; readonly fade: number }
    /** Recordings that are not stock samples: imported from a downloaded library the first time they are needed */
    readonly source?: ImportSpec
}

/** How to bring a folder of a downloaded library into the studio */
export type ImportSpec = {
    readonly library: LibraryId
    /** Folder inside the library */
    readonly folder: string
    /**
     * Cut the slow start of a soft bowed note: begin 30 ms before the level first comes within this many dB of the
     * note's steady level (its median over the first 4 s). Null keeps the start.
     */
    readonly startWithinDb: number | null
    /** Longest part kept, in seconds; a 50 ms fade ends it */
    readonly maxSeconds: number
}

/**
 * Peak in dBFS the loudest recording of a folder is raised to; the others get the same gain, so their dynamics stay.
 * Raised at import because openDAW caps zone gain and Sampler volume at 0 dB (findings, 2027-01-01).
 */
export const IMPORT_PEAK_DB = -1

export type SampleLibrary = {
    readonly ko: string
    readonly en: string
    readonly license: string
    readonly url: string
    /** Downloads it (relative to the repository) */
    readonly fetch: string
    /** Folder under the samples directory */
    readonly dir: string
    /**
     * Studio sample names are this prefix and the file name without ".wav". The prefix carries the import format: studio
     * samples cannot be deleted, so a changed format needs a new prefix (v1 had no level raise)
     */
    readonly prefix: string
}

export const SAMPLE_LIBRARIES = {
    vsco2ce: {
        ko: "VSCO 2 커뮤니티 에디션", en: "VSCO 2 Community Edition", license: "CC0-1.0",
        url: "https://github.com/sgossner/VSCO-2-CE", fetch: "scripts/fetch-vsco-violin.sh", dir: "vsco2ce", prefix: "VSCO2CE_v2_",
    },
} as const satisfies Record<string, SampleLibrary>

export type LibraryId = keyof typeof SAMPLE_LIBRARIES

export const MULTISAMPLE_FAMILIES = {
    "organ-renaissance": {
        ko: "르네상스 파이프오르간 (녹음)", en: "Renaissance pipe organ (recorded)",
        match: "^RenOrgan_Full_Room_(?<note>[A-G]#?-?\\d)_rr(?<rr>\\d+)$", octaveShift: 1,
        amp: { attack: 0.02, release: 0.6 }, stretch: 5, volume: -6,
    },
    "piano-upright": {
        ko: "업라이트 피아노 (녹음)", en: "Upright piano (recorded)",
        match: "^Upright1_Sus_(?<note>[A-G]#?-?\\d)_vl(?<vel>\\d+)_rr(?<rr>\\d+)$", octaveShift: 1,
        amp: { attack: 0.001, release: 0.4 }, stretch: 3, volume: -6,
    },
    "harp": {
        ko: "하프 (녹음)", en: "Harp (recorded)",
        match: "^EWHarp_Normal_(?<note>[A-G]#?-?\\d)_v(?<vel>\\d+)_RR(?<rr>\\d+)$", octaveShift: 1,
        amp: { attack: 0.001, release: 1.5 }, stretch: 3, volume: -6,
    },
    // VSCO 2 CE solo violin (Simon Dalzell's "LLVln"), measured 2027-01-01: arco and pizzicato names match their pitch,
    // spiccato and tremolo names are an octave low.
    "violin": {
        ko: "바이올린 독주, 길게 켜기 (녹음)", en: "Solo violin, sustained bowing with vibrato (recorded)",
        match: "^VSCO2CE_v2_LLVln_ArcoVib_(?<note>[A-G]#?-?\\d)_(?<vel>p|f)$", octaveShift: 0, layers: ["p", "f"],
        amp: { attack: 0.04, release: 0.35 }, stretch: 2, volume: 0, voices: 4,
        loop: { start: 2, end: 7.5, fade: 0.3 },
        source: { library: "vsco2ce", folder: "Strings/Solo Violin/Arco Vib", startWithinDb: 9, maxSeconds: 8 },
    },
    "violin-spiccato": {
        ko: "바이올린 독주, 짧게 튕기기 (녹음)", en: "Solo violin, spiccato (recorded)",
        match: "^VSCO2CE_v2_LLVln_spic_(?<note>[A-G]#?-?\\d)_v(?<vel>\\d+)_rr(?<rr>\\d+)$", octaveShift: 1,
        amp: { attack: 0.002, release: 0.15 }, stretch: 2, volume: 0, voices: 8,
        source: { library: "vsco2ce", folder: "Strings/Solo Violin/spic", startWithinDb: null, maxSeconds: 3 },
    },
    "violin-pizzicato": {
        ko: "바이올린 독주, 손가락으로 뜯기 (녹음)", en: "Solo violin, pizzicato (recorded)",
        match: "^VSCO2CE_v2_LLVln_Pizz_(?<note>[A-G]#?-?\\d)_(?<vel>p|f)(?:_RR(?<rr>\\d+))?$", octaveShift: 0, layers: ["p", "f"],
        amp: { attack: 0.001, release: 0.3 }, stretch: 2, volume: 0, voices: 8,
        source: { library: "vsco2ce", folder: "Strings/Solo Violin/Pizz", startWithinDb: null, maxSeconds: 4 },
    },
    "violin-tremolo": {
        ko: "바이올린 독주, 빠르게 떨기 (녹음)", en: "Solo violin, tremolo (recorded)",
        match: "^VSCO2CE_v2_LLVln_trem_(?<note>[A-G]#?-?\\d)_v(?<vel>\\d+)_rr(?<rr>\\d+)$", octaveShift: 1,
        amp: { attack: 0.01, release: 0.3 }, stretch: 2, volume: 0, voices: 4,
        loop: { start: 1.5, end: 6.5, fade: 0.3 },
        source: { library: "vsco2ce", folder: "Strings/Solo Violin/Trem", startWithinDb: null, maxSeconds: 7 },
    },
} as const satisfies Record<string, MultisampleFamily>

export type FamilyId = keyof typeof MULTISAMPLE_FAMILIES

const PITCH_CLASS: Readonly<Record<string, number>> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }

/** "A#3" -> 57 with C4 = 60, before the family's octave shift */
export const noteNumber = (name: string): number | null => {
    const m = /^([A-G])(#?)(-?\d)$/.exec(name)
    if (m === null) {return null}
    return (Number(m[3]) + 1) * 12 + (PITCH_CLASS[m[1] as string] as number) + (m[2] === "#" ? 1 : 0)
}

export type ParsedSample = SampleInfo & { readonly key: number; readonly layer: number; readonly take: number }

/** The family's samples with their key (after the octave shift), velocity layer index (0 = softest) and take. */
export const parseFamily = (samples: readonly SampleInfo[], family: MultisampleFamily): ParsedSample[] => {
    const pattern = new RegExp(family.match)
    const found: { sample: SampleInfo; key: number; layerName: string; take: number }[] = []
    for (const sample of samples) {
        const groups = pattern.exec(sample.name)?.groups
        const note = groups?.note === undefined ? null : noteNumber(groups.note)
        if (groups === undefined || note === null) {continue}
        found.push({ sample, key: note + 12 * family.octaveShift, layerName: groups.vel ?? "0", take: Number(groups.rr ?? 1) })
    }
    const names = [...new Set(found.map(f => f.layerName))]
    const order = family.layers ?? names.sort((a, b) => Number(a) - Number(b))
    return found.map(f => ({ ...f.sample, key: f.key, layer: Math.max(0, order.indexOf(f.layerName)), take: f.take }))
}

export type ZonePlan = {
    readonly sampleUuid: string
    readonly sampleName: string
    readonly keyLow: number
    readonly keyHigh: number
    readonly rootKey: number
    readonly velocityLow: number
    readonly velocityHigh: number
    /** Fine tuning in cents that brings the recording to its note */
    readonly tune?: number
    /** Sustain loop in frames, when the family loops and the sample is long enough */
    readonly loop?: { readonly start: number; readonly end: number; readonly fade: number }
}

/**
 * Zones covering the keyboard: each recorded key reaches halfway to its neighbours, the outer ones `stretch` keys
 * further, and velocity layers split 1-127 evenly. One take per key and layer (the first): round robin needs every key
 * to have the same number of takes, which recorded sets rarely do.
 */
export type ZoneOptions = {
    readonly loop?: MultisampleFamily["loop"]
    /** Measured tuning of each sample in cents, by sample name (positive is sharp) */
    readonly cents?: ReadonlyMap<string, number>
}

/** Largest tuning correction trusted; a bigger reading is a measurement error (a harmonic), not a mistuned recording */
export const MAX_TUNE_CENTS = 30

export const planZones = (samples: readonly ParsedSample[], stretch: number, options: ZoneOptions = {}): ZonePlan[] => {
    const { loop, cents } = options
    const first = new Map<string, ParsedSample>()
    for (const s of [...samples].sort((a, b) => a.take - b.take)) {
        const k = `${s.key}:${s.layer}`
        if (!first.has(k)) {first.set(k, s)}
    }
    const chosen = [...first.values()]
    const layers = [...new Set(chosen.map(s => s.layer))].sort((a, b) => a - b)
    const zones: ZonePlan[] = []
    for (const [li, layer] of layers.entries()) {
        const inLayer = chosen.filter(s => s.layer === layer).sort((a, b) => a.key - b.key)
        const velocityLow = Math.round(1 + (126 * li) / layers.length), velocityHigh = Math.round(1 + (126 * (li + 1)) / layers.length) - (li === layers.length - 1 ? 0 : 1)
        inLayer.forEach((s, i) => {
            const prev = inLayer[i - 1], next = inLayer[i + 1]
            const keyLow = prev === undefined ? Math.max(0, s.key - stretch) : Math.floor((prev.key + s.key) / 2) + 1
            const keyHigh = next === undefined ? Math.min(127, s.key + stretch) : Math.floor((s.key + next.key) / 2)
            const rate = s.sampleRate ?? 44100
            const looped = loop !== undefined && s.duration >= loop.end
                ? { loop: { start: Math.round(loop.start * rate), end: Math.round(loop.end * rate), fade: loop.fade } } : {}
            const off = cents?.get(s.name)
            const tune = off !== undefined && Math.abs(off) <= MAX_TUNE_CENTS && Math.round(off) !== 0 ? { tune: -Math.round(off) } : {}
            zones.push({
                sampleUuid: s.uuid, sampleName: s.name, keyLow, keyHigh, rootKey: s.key, velocityLow, velocityHigh: li === layers.length - 1 ? 127 : velocityHigh,
                ...looped, ...tune,
            })
        })
    }
    return zones
}

/** Studio sample name for a library file: "VSCO2CE_v2_" + "LLVln_ArcoVib_A3_f" */
export const studioSampleName = (library: LibraryId, file: string): string => SAMPLE_LIBRARIES[library].prefix + file.replace(/\.wav$/i, "")

/**
 * The part of a recording to import, in frames: from the start (or where a slow bowed start reaches its steady level,
 * less 30 ms) for at most `maxSeconds`. Works on a mono mix; the caller cuts every channel the same way and fades the end.
 */
export const importWindow = (mono: Float32Array, sampleRate: number, spec: Pick<ImportSpec, "startWithinDb" | "maxSeconds">): { start: number; end: number } => {
    let start = 0
    const within = spec.startWithinDb
    if (within !== null) {
        const hop = Math.round(0.02 * sampleRate)
        const levels: number[] = []
        for (let i = 0; i + hop <= Math.min(mono.length, 4 * sampleRate); i += hop) {
            let sum = 0
            for (let j = i; j < i + hop; j++) {sum += (mono[j] as number) ** 2}
            levels.push(10 * Math.log10(sum / hop + 1e-20))
        }
        const steady = [...levels].sort((a, b) => a - b)[Math.floor(levels.length / 2)] ?? 0
        const first = levels.findIndex(l => l >= steady - within)
        start = Math.max(0, first * hop - Math.round(0.03 * sampleRate))
    }
    return { start, end: Math.min(mono.length, start + Math.round(spec.maxSeconds * sampleRate)) }
}

/** The family whose names match most of these sample names, if any: which recorded instrument a Sampler track plays */
export const familyOf = (sampleNames: readonly string[]): FamilyId | null => {
    let best: FamilyId | null = null, hits = 0
    for (const [id, family] of Object.entries(MULTISAMPLE_FAMILIES) as [FamilyId, MultisampleFamily][]) {
        const pattern = new RegExp(family.match)
        const n = sampleNames.filter(name => pattern.test(name)).length
        if (n > hits) {best = id; hits = n}
    }
    return hits * 2 > sampleNames.length ? best : null
}
