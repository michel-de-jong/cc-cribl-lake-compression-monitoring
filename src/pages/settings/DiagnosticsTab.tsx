import { Button, Card, Collapse, IconButton, Modal, SelectPillter, Tag, Text, Toast } from '@capra/core';
import { Copy, Play } from '@capra/icons';
import { useState } from 'react';
import { errorMessage } from '../../api/http';
import { CHECKS, SAMPLE_RATE, createContext, runFileSizeCheck, runSampledSizeCheck, type CheckContext, type CheckResult, type CheckStatus } from '../../diagnostics/checks';
import { buildOutputIndex, feedsByDataset, type OutputRef } from '../../domain/mapping';

type Outcome = { state: 'running' } | { state: 'done'; result: CheckResult } | { state: 'error'; message: string; raw: unknown };

function statusTag(status: CheckStatus) {
  switch (status) {
    case 'pass':
      return { color: 'success', label: 'Pass' } as const;
    case 'warn':
      return { color: 'warning', label: 'Check' } as const;
    case 'fail':
      return { color: 'danger', label: 'Fail' } as const;
    case 'info':
      return { color: 'info', label: 'Info' } as const;
    default: {
      const unhandled: never = status;
      throw new Error(`Unhandled status: ${String(unhandled)}`);
    }
  }
}

async function copyJson(value: unknown) {
  try {
    await navigator.clipboard.writeText(JSON.stringify(value, null, 2));
    Toast.success('Copied to the clipboard.');
  } catch {
    Toast.error('The browser blocked clipboard access. Select the text and copy it instead.');
  }
}

function CheckCard({ title, description, outcome }: { title: string; description: string; outcome: Outcome | undefined }) {
  const tag =
    outcome?.state === 'done'
      ? statusTag(outcome.result.status)
      : outcome?.state === 'error'
        ? ({ color: 'danger', label: 'Error' } as const)
        : outcome?.state === 'running'
          ? ({ color: 'default', label: 'Running' } as const)
          : ({ color: 'default', label: 'Not run' } as const);
  const raw = outcome?.state === 'done' ? outcome.result.raw : outcome?.state === 'error' ? outcome.raw : undefined;

  return (
    <Card>
      <Card.Header>
        <Card.Title>{title}</Card.Title>
        <Card.Description>{description}</Card.Description>
        <Card.Action>
          <Tag color={tag.color} size="sm">
            {tag.label}
          </Tag>
        </Card.Action>
      </Card.Header>
      {(outcome?.state === 'done' || outcome?.state === 'error') && (
        <Card.Content>
          <Text as="p" variant="body-md-semibold">
            {outcome.state === 'done' ? outcome.result.summary : outcome.message}
          </Text>
          {outcome.state === 'done' && outcome.result.details.length > 0 && (
            <ul className="plain-list step-details">
              {outcome.result.details.map((detail) => (
                <li key={detail}>
                  <Text variant="body-sm-normal" color="secondary">
                    {detail}
                  </Text>
                </li>
              ))}
            </ul>
          )}
          {raw !== undefined && (
            <Collapse
              title="Raw response"
              headerTrailingContentSlot={<IconButton icon={Copy} aria-label={`Copy raw response for ${title}`} size="sm" variant="tertiary" onClick={() => void copyJson(raw)} />}
            >
              <pre className="raw-json">{JSON.stringify(raw, null, 2)}</pre>
            </Collapse>
          )}
        </Card.Content>
      )}
    </Card>
  );
}

export function DiagnosticsTab() {
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
  const [isRunning, setIsRunning] = useState(false);
  const [context, setContext] = useState<CheckContext>();
  const [feeds, setFeeds] = useState<Map<string, OutputRef[]>>();
  const [sampleDataset, setSampleDataset] = useState<string>();
  const [sampleConfirm, setSampleConfirm] = useState(false);
  const [sampleOutcome, setSampleOutcome] = useState<Outcome>();
  const [filesConfirm, setFilesConfirm] = useState(false);
  const [filesOutcome, setFilesOutcome] = useState<Outcome>();

  const runAll = async () => {
    setIsRunning(true);
    setOutcomes({});
    const fresh = createContext();
    setContext(fresh);
    for (const check of CHECKS) {
      setOutcomes((current) => ({ ...current, [check.id]: { state: 'running' } }));
      let outcome: Outcome;
      try {
        outcome = { state: 'done', result: await check.run(fresh) };
      } catch (error) {
        outcome = { state: 'error', message: errorMessage(error), raw: error instanceof Error ? { message: error.message } : error };
      }
      setOutcomes((current) => ({ ...current, [check.id]: outcome }));
    }
    try {
      const { groups } = await fresh.groups();
      setFeeds(feedsByDataset(buildOutputIndex(groups.map((group) => ({ groupId: group.id, outputs: group.lakeOutputs ?? [] })))));
    } catch {
      setFeeds(new Map());
    }
    setIsRunning(false);
  };

  const runSample = async () => {
    setSampleConfirm(false);
    if (!sampleDataset || !context) return;
    setSampleOutcome({ state: 'running' });
    try {
      setSampleOutcome({ state: 'done', result: await runSampledSizeCheck(sampleDataset, feeds?.get(sampleDataset) ?? []) });
    } catch (error) {
      setSampleOutcome({ state: 'error', message: errorMessage(error), raw: error instanceof Error ? { message: error.message } : error });
    }
  };

  const runFiles = async () => {
    setFilesConfirm(false);
    setFilesOutcome({ state: 'running' });
    try {
      setFilesOutcome({ state: 'done', result: await runFileSizeCheck(context ?? createContext()) });
    } catch (error) {
      setFilesOutcome({ state: 'error', message: errorMessage(error), raw: error instanceof Error ? { message: error.message } : error });
    }
  };

  const datasetOptions = [...(feeds?.keys() ?? [])].sort().map((id) => ({ value: id, label: id }));

  return (
    <div className="stack">
      <Text as="p" color="secondary">
        These checks read your Workspace to confirm the assumptions the App relies on. They change nothing. Some run Cribl Search jobs.
        Use the raw responses when reporting a problem; they contain Dataset and Destination names, so review them before sharing.
      </Text>
      <div className="actions-row">
        <Button variant="primary" leadingIcon={Play} pending={isRunning} onClick={() => void runAll()}>
          Run checks
        </Button>
      </div>

      {CHECKS.map((check) => (
        <CheckCard key={check.id} title={check.title} description={check.description} outcome={outcomes[check.id]} />
      ))}

      <Card>
        <Card.Header>
          <Card.Title>Stream count vs. stored event text</Card.Title>
          <Card.Description>
            {`Optional. Compares the bytes Stream counted for one Dataset in the last 24 hours with the size of its stored events, estimated from a ${SAMPLE_RATE * 100}% sample. Most useful for Parquet Datasets.`}
          </Card.Description>
        </Card.Header>
        <Card.Content>
          {feeds === undefined ? (
            <Text as="p" variant="body-sm-normal" color="secondary">
              Run the checks first to list the Datasets that Stream writes to.
            </Text>
          ) : (
            <div className="actions-row">
              <SelectPillter
                label="Dataset"
                options={datasetOptions}
                selectedValues={sampleDataset ? [sampleDataset] : []}
                onChange={(values) => setSampleDataset(values[0])}
              />
              <Button variant="secondary" disabled={!sampleDataset || sampleOutcome?.state === 'running'} onClick={() => setSampleConfirm(true)}>
                Run sampled check
              </Button>
            </div>
          )}
        </Card.Content>
      </Card>
      <Card>
        <Card.Header>
          <Card.Title>File sizes</Card.Title>
          <Card.Description>
            Optional. Lists the files each Dataset wrote in the last 24 hours and shows their average stored size and the data Stream
            sent per file. A ratio below 1:1 usually means many small files.
          </Card.Description>
        </Card.Header>
        <Card.Content>
          <div className="actions-row">
            <Button variant="secondary" disabled={filesOutcome?.state === 'running'} onClick={() => setFilesConfirm(true)}>
              Run file size check
            </Button>
          </div>
        </Card.Content>
      </Card>
      {filesOutcome && <CheckCard title="File sizes" description="Files per Dataset in the last 24 hours" outcome={filesOutcome} />}

      {sampleOutcome && <CheckCard title={`Sampled check: ${sampleDataset ?? ''}`} description="Stream count vs. stored event text" outcome={sampleOutcome} />}

      <Modal
        isOpen={sampleConfirm}
        onIsOpenChange={setSampleConfirm}
        title="Run a sampled Search?"
        confirmButtonText="Run Search"
        cancelButtonText="Cancel"
        onConfirm={() => void runSample()}
      >
        <Text as="p">
          {`This runs a Cribl Search job over the last 24 hours of ${sampleDataset ?? ''} with ${SAMPLE_RATE * 100}% sampling. It reads stored data and uses Search capacity, but changes nothing.`}
        </Text>
      </Modal>
      <Modal
        isOpen={filesConfirm}
        onIsOpenChange={setFilesConfirm}
        title="Run the file size check?"
        confirmButtonText="Run check"
        cancelButtonText="Cancel"
        onConfirm={() => void runFiles()}
      >
        <Text as="p">
          This runs two Cribl Search jobs: one lists the files each Dataset wrote in the last 24 hours without reading their events,
          and one sums the bytes Stream sent. It changes nothing.
        </Text>
      </Modal>
    </div>
  );
}
