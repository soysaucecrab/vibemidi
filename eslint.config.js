import js from "@eslint/js"
import tseslint from "typescript-eslint"

export default tseslint.config(
    { ignores: ["**/node_modules/", "**/dist/", "build/", "reference/", "eval/"] },
    js.configs.recommended,
    ...tseslint.configs.strict,
    {
        rules: {
            "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
        },
    },
    {
        files: ["packages/*/test/**"],
        rules: {
            "@typescript-eslint/no-non-null-assertion": "off",
        },
    },
)
