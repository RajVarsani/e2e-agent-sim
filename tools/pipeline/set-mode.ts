// Switch the pipeline arm: bun run pipeline:mode <baseline|deterministic|ai|hybrid|spec>
// Writes pipeline.json and the agent-facing files (AGENTS.md, CLAUDE.md, .claude/skills/e2e-update)
// for that arm. Commit the result to main; CI reads the mode from the base branch.
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dir, "../..");
const docs = path.join(import.meta.dir, "agent-docs");
const modes = JSON.parse(fs.readFileSync(path.join(import.meta.dir, "modes.json"), "utf8"));
const mode = process.argv[2];
if (!mode || !modes[mode]) { console.error(`usage: bun run pipeline:mode <${Object.keys(modes).join("|")}>`); process.exit(1); }

fs.writeFileSync(path.join(root, "pipeline.json"), JSON.stringify({ mode }, null, 2) + "\n");
fs.writeFileSync(path.join(root, "AGENTS.md"), fs.readFileSync(path.join(docs, "common.md"), "utf8") + fs.readFileSync(path.join(docs, `${mode}.md`), "utf8"));
fs.writeFileSync(path.join(root, "CLAUDE.md"), "@AGENTS.md\n");
const skillDir = path.join(root, ".claude/skills/e2e-update");
const skill = { deterministic: "gates", hybrid: "gates", spec: "spec" }[mode as string];
fs.rmSync(skillDir, { recursive: true, force: true });
if (skill) { fs.mkdirSync(skillDir, { recursive: true }); fs.copyFileSync(path.join(docs, "skills", `${skill}.md`), path.join(skillDir, "SKILL.md")); }
console.log(`pipeline mode: ${mode}\n  ${JSON.stringify(modes[mode])}\n  wrote pipeline.json, AGENTS.md, CLAUDE.md${skill ? ", .claude/skills/e2e-update/SKILL.md" : " (no e2e skill in this arm)"}\nCommit and push to main to switch the arm.`);
