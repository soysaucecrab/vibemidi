// Forms (SPEC 6.5): section layouts a blueprint can start from. The model picks a form, adapts bars and names to the
// use (a game loop is short and repeats, a concert piece has an arc), and writes the chords and themes.

import type { Texture } from "./blueprint.ts"

export type FormSection = {
    readonly name: string
    readonly bars: number
    readonly texture: Texture
    readonly dynamic: number
    /** What the section does, for the model writing its chords */
    readonly role: string
}

export type Form = {
    readonly ko: string
    readonly en: string
    readonly about: string
    readonly ensembles: readonly ("organ" | "piano")[]
    /** Repeats seamlessly (games, backgrounds) */
    readonly loops: boolean
    readonly sections: readonly FormSection[]
}

export const FORMS = {
    "chorale": {
        ko: "코랄", en: "chorale",
        about: "A hymn in four voices: two phrases, the first ending on the dominant, the second on the tonic.",
        ensembles: ["organ", "piano"], loops: false,
        sections: [
            { name: "Phrase 1", bars: 4, texture: "chorale", dynamic: 0.6, role: "Tonic to a half cadence on V" },
            { name: "Phrase 2", bars: 4, texture: "chorale", dynamic: 0.7, role: "Answer, ending V-I" },
        ],
    },
    "a-b-a": {
        ko: "세도막 형식 (A-B-A)", en: "ternary (A-B-A)",
        about: "A theme, a contrasting middle (other key area or texture), the theme again with a stronger ending.",
        ensembles: ["organ", "piano"], loops: false,
        sections: [
            { name: "A", bars: 8, texture: "melody", dynamic: 0.6, role: "Theme in the tonic, ending on I" },
            { name: "B", bars: 8, texture: "arpeggio", dynamic: 0.45, role: "Contrast: relative key or subdominant, ending on V of the home key" },
            { name: "A'", bars: 8, texture: "melody", dynamic: 0.8, role: "Theme again, final cadence" },
        ],
    },
    "eight-bar-loop": {
        ko: "8마디 루프", en: "eight-bar loop",
        about: "Eight bars that repeat without a seam: the last chord leads back into the first.",
        ensembles: ["piano", "organ"], loops: true,
        sections: [
            { name: "Loop", bars: 8, texture: "arpeggio", dynamic: 0.5, role: "A progression whose last chord (often V) leads back to the first" },
        ],
    },
    "variations": {
        ko: "변주곡", en: "theme and variations",
        about: "One harmonic plan heard several times, each time in another texture, growing to a full ending.",
        ensembles: ["organ", "piano"], loops: false,
        sections: [
            { name: "Theme", bars: 8, texture: "melody", dynamic: 0.5, role: "The theme over the plan" },
            { name: "Variation 1", bars: 8, texture: "arpeggio", dynamic: 0.5, role: "Same chords, flowing" },
            { name: "Variation 2", bars: 8, texture: "toccata", dynamic: 0.85, role: "Same chords, brilliant" },
            { name: "Finale", bars: 8, texture: "chorale", dynamic: 1, role: "Same chords, full and broad, ending on I" },
        ],
    },
    "toccata": {
        ko: "토카타", en: "toccata",
        about: "A grand opening in full chords, running toccata figuration, a broad chorale-like climax.",
        ensembles: ["organ"], loops: false,
        sections: [
            { name: "Intro", bars: 4, texture: "chorale", dynamic: 0.9, role: "Grand opening chords in the tonic, often ending on V" },
            { name: "Toccata", bars: 16, texture: "toccata", dynamic: 1, role: "Running figuration through a sequence, ending on V" },
            { name: "Chorale", bars: 8, texture: "melody", dynamic: 0.6, role: "A broad theme, quieter" },
            { name: "Finale", bars: 4, texture: "chorale", dynamic: 1, role: "Final cadence, held tonic" },
        ],
    },
    "toccata-and-fugue": {
        ko: "토카타와 푸가", en: "toccata and fugue",
        about: "Grand chords and a toccata, then a fugue on a short subject, and a broad final cadence.",
        ensembles: ["organ"], loops: false,
        sections: [
            { name: "Intro", bars: 4, texture: "chorale", dynamic: 0.9, role: "Grand opening chords, ending on V" },
            { name: "Toccata", bars: 8, texture: "toccata", dynamic: 1, role: "Running figuration, ending on V" },
            { name: "Fugue", bars: 12, texture: "fugue", dynamic: 0.75, role: "A 2-bar subject: four entries (tonic, dominant, tonic, dominant) then a 4-bar episode to V" },
            { name: "Finale", bars: 4, texture: "chorale", dynamic: 1, role: "Final cadence, held tonic" },
        ],
    },
} as const satisfies Record<string, Form>

export type FormId = keyof typeof FORMS
