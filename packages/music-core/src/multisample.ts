// Multi-sample instruments: recorded notes named by pitch, velocity layer and round-robin take ("Upright1_Sus_C4_vl2_rr1"),
// laid out over the keyboard as Sampler zones. Families are data; the octave of a family's names is measured, not
// assumed (sources number octaves differently), and kept in `octaveShift`.

export type SampleInfo = { readonly uuid: string; readonly name: string; readonly duration: number }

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
}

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
}

/**
 * Zones covering the keyboard: each recorded key reaches halfway to its neighbours, the outer ones `stretch` keys
 * further, and velocity layers split 1-127 evenly. One take per key and layer (the first): round robin needs every key
 * to have the same number of takes, which recorded sets rarely do.
 */
export const planZones = (samples: readonly ParsedSample[], stretch: number): ZonePlan[] => {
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
            zones.push({ sampleUuid: s.uuid, sampleName: s.name, keyLow, keyHigh, rootKey: s.key, velocityLow, velocityHigh: li === layers.length - 1 ? 127 : velocityHigh })
        })
    }
    return zones
}
