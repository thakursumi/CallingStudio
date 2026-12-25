import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const workflows = [
  { file: 'workflows/Calling-Studio-Call-Analysis.json', minNodes: 4 },
  { file: 'workflows/Calling-Studio-Lead-Followup.json', minNodes: 3 },
  { file: 'workflows/Calling-Studio-Appointment-Request.json', minNodes: 3 },
  { file: 'workflows/Calling-Studio-Campaign-Analytics.json', minNodes: 3 }
];

for (const wf of workflows) {
  const parsed = JSON.parse(readFileSync(wf.file, 'utf8'));
  assert.ok(parsed.name && Array.isArray(parsed.nodes), `${wf.file}: invalid n8n workflow structure`);
  assert.ok(parsed.nodes.length >= wf.minNodes, `${wf.file}: expected at least ${wf.minNodes} nodes`);
  assert.ok(parsed.connections && typeof parsed.connections === 'object', `${wf.file}: missing connections`);
  console.log(`Workflow OK: ${parsed.name} (${parsed.nodes.length} nodes)`);
}
