// Runs locally the same checks as .github/workflows/release.yml and
// .github/workflows/audit.yml, in the same order. Keep both lists in sync.
//
//   npm run check            everything (what CI runs)
//   npm run check -- --fast  skips the two dependency audits
import { spawnSync } from "node:child_process";

const fast = process.argv.includes("--fast");
const steps = [
  ["npm run lint"],
  ["npm run test:frontend"],
  ["npm run test:ui"],
  ["npx vite build"],
  ["cargo fmt --all -- --check", "src-tauri", "Rode `cargo fmt --all` em src-tauri e faça o commit."],
  ["cargo clippy --locked --all-targets -- -D warnings", "src-tauri"],
  ["cargo test --locked --lib", "src-tauri"],
  ...(fast
    ? []
    : [
        ["npm audit --audit-level=moderate", ".", "Tente `npm audit fix`."],
        ["cargo audit", "src-tauri", "Atualize o crate indicado com `cargo update -p <crate>`."],
      ]),
];

const started = Date.now();
for (const [command, cwd = ".", hint] of steps) {
  console.log(`\n▶ ${command}${cwd === "." ? "" : `  (${cwd})`}`);
  const { status } = spawnSync(command, { cwd, shell: true, stdio: "inherit" });
  if (status !== 0) {
    console.error(`\n✖ Falhou: ${command}${hint ? `\n  ${hint}` : ""}`);
    process.exit(status ?? 1);
  }
}
console.log(`\n✔ Tudo certo (${Math.round((Date.now() - started) / 1000)}s). O CI deve passar.`);
