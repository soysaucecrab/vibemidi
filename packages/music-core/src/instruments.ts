// Practical sounding ranges as MIDI note numbers, for the range check (SPEC 6.6). Approximate: comfortable written
// ranges from common orchestration tables, transposing instruments converted to sounding pitch. Synths have none.

export const INSTRUMENT_RANGES = {
    "piano": [21, 108],
    "organ-manual": [36, 96],
    "organ-pedal": [36, 67],
    "harpsichord": [29, 89],
    "tubular-bells": [60, 77],
    "glockenspiel": [79, 108],
    "marimba": [45, 96],
    "guitar": [40, 88],
    "bass-guitar": [28, 67],
    "violin": [55, 103],
    "viola": [48, 91],
    "cello": [36, 76],
    "contrabass": [28, 67],
    "flute": [60, 96],
    "oboe": [58, 91],
    "clarinet": [50, 94],
    "bassoon": [34, 75],
    "trumpet": [54, 82],
    "horn": [34, 77],
    "trombone": [40, 72],
    "tuba": [28, 58],
    "soprano": [60, 81],
    "alto": [55, 76],
    "tenor": [48, 69],
    "bass-voice": [40, 64],
} as const satisfies Record<string, readonly [number, number]>

export type Instrument = keyof typeof INSTRUMENT_RANGES
