// Copies response and request examples from the bundled openapi.json into test fixtures, so unit tests
// run against documented shapes instead of invented ones. Run: node scripts/extract-spec-fixtures.mjs
// openapi.json is not committed: it is the spec the Create App wizard downloads into the project root.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

if (!existsSync('openapi.json')) {
  console.error('openapi.json not found in the project root. Download the OpenAPI spec from your Cribl Leader first.');
  process.exit(1);
}
const spec = JSON.parse(readFileSync('openapi.json', 'utf8'));
const examples = spec.components.examples;
const outDir = join('src', '__fixtures__', 'spec');
mkdirSync(outDir, { recursive: true });

const pick = (name) => {
  const example = examples[name];
  if (!example) throw new Error(`Example ${name} not found in openapi.json`);
  return example.value;
};

const fixtures = {
  'group-list.json': pick('GroupListResponseExamplesWorkerGroups'),
  'pack-list.json': pick('PackListResponseExamplesPackList'),
  'version-status.json': pick('VersionStatusResponseExamplesWorkingTreeStatus'),
  'version-commit.json': pick('VersionCommitResponseExamplesCommitCreated'),
  'group-deploy.json': pick('GroupDeployResponseExamplesWorkerGroup'),
  'output-cribl-lake.json': pick('OutputCreateExamplesCriblLake'),
  'lake-dataset-json.json': pick('LakeDatasetCreateExamplesJsonDataset'),
};

for (const [file, value] of Object.entries(fixtures)) {
  writeFileSync(join(outDir, file), `${JSON.stringify(value, null, 2)}\n`);
}

const ndjson = [pick('SearchResultsStreamExamplesResultsHeader'), pick('SearchResultsStreamExamplesResultEvent')]
  .map((line) => JSON.stringify(line))
  .join('\n');
writeFileSync(join(outDir, 'search-results.ndjson'), `${ndjson}\n`);

writeFileSync(
  join(outDir, 'SOURCE.md'),
  `Extracted from openapi.json ${spec.info.version} by scripts/extract-spec-fixtures.mjs. Do not edit by hand.\n` +
    'These are documented example shapes, not live responses from a Workspace.\n',
);
console.log(`Wrote ${Object.keys(fixtures).length + 1} fixtures to ${outDir}`);
