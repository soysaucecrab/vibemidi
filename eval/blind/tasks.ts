// The blind comparison's tasks (SPEC M3): the same request, same song, same model, with VibeMIDI (A) and with
// openDAW's own relay tools (B). Songs are 16-bar excerpts of POP909-CL, starting where the melody enters.
// `scope` is for the run log only (to measure changes outside the request); listeners never see it.

export type SongDef = {
    readonly id: string
    /** 1-based bar of the source file where the excerpt starts */
    readonly startBar: number
}

export type TaskDef = {
    readonly id: string
    readonly song: string
    readonly kind: "notes" | "sound"
    /** Exactly what the model receives, and what listeners read */
    readonly request: string
    readonly scope: { readonly track: string; readonly fromBar: number; readonly toBar: number }
}

export const BARS = 16
export const MARKERS = [{ bar: 1, label: "1절" }, { bar: 9, label: "2절" }] as const

export const SONGS: readonly SongDef[] = [
    { id: "021", startBar: 5 },
    { id: "063", startBar: 12 },
    { id: "142", startBar: 7 },
]

export const TASKS: readonly TaskDef[] = [
    { id: "T1", song: "021", kind: "notes", request: "2절 피아노가 너무 바빠. 좀 덜 바쁘게 해줘", scope: { track: "Piano", fromBar: 9, toBar: 16 } },
    { id: "T2", song: "021", kind: "sound", request: "멜로디 5~8마디를 물속에서 들리는 것처럼 먹먹하게 해줘", scope: { track: "Melody", fromBar: 5, toBar: 8 } },
    { id: "T3", song: "063", kind: "notes", request: "브릿지 트랙이 너무 기계 같아. 사람이 연주한 것처럼 해줘", scope: { track: "Bridge", fromBar: 1, toBar: 16 } },
    { id: "T4", song: "063", kind: "sound", request: "13~16마디 피아노를 멀리서 들리는 것처럼 해줘", scope: { track: "Piano", fromBar: 13, toBar: 16 } },
    { id: "T5", song: "142", kind: "notes", request: "1절 멜로디를 짧게 톡톡 끊어서 연주하게 해줘", scope: { track: "Melody", fromBar: 1, toBar: 8 } },
    { id: "T6", song: "142", kind: "sound", request: "2절 피아노를 옛날 라디오에서 나오는 소리처럼 해줘", scope: { track: "Piano", fromBar: 9, toBar: 16 } },
]

/** Added to every request in both conditions: nobody answers questions during the run. */
export const UNATTENDED = "\n\n(지금 자리를 비워서 질문에 답할 수 없어요. 애매하면 가장 그럴듯하게 판단해서 끝까지 해 주세요.)"

export const BPM_FALLBACK = 100
/** Seconds of every take: the 16 bars plus one bar for release tails */
export const takeSeconds = (bpm: number) => (BARS + 1) * 4 * 60 / bpm
