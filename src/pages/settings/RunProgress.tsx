import { Card, Step, Stepper, Text } from '@capra/core';
import type { GroupRun, StepState } from '../../setup/install';

type StepVariant = 'waiting' | 'current' | 'complete' | 'blocked';

function variantFor(state: StepState): StepVariant {
  switch (state) {
    case 'pending':
      return 'waiting';
    case 'running':
      return 'current';
    case 'done':
    case 'skipped':
      return 'complete';
    case 'failed':
      return 'blocked';
    default: {
      const unhandled: never = state;
      throw new Error(`Unhandled step state: ${String(unhandled)}`);
    }
  }
}

export function RunProgress({ run, title }: { run: GroupRun; title: string }) {
  const details = run.steps.filter((step) => step.detail);
  return (
    <Card>
      <Card.Header>
        <Card.Title>{title}</Card.Title>
      </Card.Header>
      <Card.Content>
        <Stepper aria-label={title}>
          {run.steps.map((step) => (
            <Step key={step.label} title={step.label} variant={variantFor(step.state)} subtitle={step.state === 'skipped' ? 'Skipped' : undefined} />
          ))}
        </Stepper>
        {details.length > 0 && (
          <ul className="plain-list step-details">
            {details.map((step) => (
              <li key={step.label}>
                <Text variant="body-sm-semibold">{step.label}:</Text>{' '}
                <Text variant="body-sm-normal" color={step.state === 'failed' ? 'attention' : 'secondary'}>
                  {step.detail}
                </Text>
              </li>
            ))}
          </ul>
        )}
        {run.committedFiles.length > 0 && (
          <Text as="p" variant="body-sm-normal" color="secondary">
            Committed files: {run.committedFiles.join(', ')}
          </Text>
        )}
      </Card.Content>
    </Card>
  );
}
