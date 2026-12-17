import { Alert, Button, Card, Modal, NumberField, Radio, RadioGroup, SelectField, Spinner, Switch, Text, TextField, Toast } from '@capra/core';
import { useCallback, useEffect, useState } from 'react';
import { errorMessage } from '../../api/http';
import { CREDIT_RATE_PRESETS, SCHEDULE, SCHEDULE_INTERVALS, SEARCH_PACK } from '../../config';
import { usePreferences } from '../../data/preferencesState';
import { applySchedule, loadScheduleState, removeSchedule, type ScheduleState } from '../../data/scheduled';
import { createContext } from '../../diagnostics/checks';
import { isValidRate } from '../../domain/cost';
import { isHiddenDataset } from '../../domain/coverage';
import { checkCron } from '../../domain/cron';
import { buildOutputIndex, feedsByDataset } from '../../domain/mapping';
import {
  DEFAULT_INTERVAL,
  SCHEDULED_SEARCHES,
  frequentVolumeSearches,
  plannedKeys,
  plannedSearches,
  presetCrons,
  presetFor,
  savedCrons,
  scheduleDrift,
  scheduleLoad,
  type RunStatus,
  type ScheduleCrons,
  type ScheduleIntervalId,
  type SchedulePlan,
} from '../../domain/schedule';

type ScheduleChoice = ScheduleIntervalId | 'custom';

const isInterval = (value: unknown): value is ScheduleIntervalId => SCHEDULE_INTERVALS.some((entry) => entry.id === value);

function describeRuns(runsPerDay: number, everyDay: boolean): string {
  const runs = `${runsPerDay} ${runsPerDay === 1 ? 'run' : 'runs'} a day`;
  return everyDay ? runs : `${runs} on the days it runs`;
}

type Environment = { includePack: boolean; fedDatasets: string[] };

async function loadEnvironment(): Promise<Environment> {
  const context = createContext();
  const [{ groups }, datasets] = await Promise.all([context.groups(), context.datasets()]);
  const feeds = feedsByDataset(buildOutputIndex(groups.map((group) => ({ groupId: group.id, outputs: group.lakeOutputs ?? [] }))));
  return {
    includePack: groups.some((group) => group.pack),
    fedDatasets: datasets
      .filter((dataset) => !isHiddenDataset(dataset) && feeds.has(dataset.id))
      .map((dataset) => dataset.id)
      .sort(),
  };
}

function describeRun(status: RunStatus | undefined): string {
  if (!status) return 'Unknown';
  const parts = [status.completed ? `Last run ${new Date(status.completed.ranAt).toLocaleString()}` : 'No completed run yet'];
  if (status.failed) parts.push(`latest run ${status.failed.status}${status.failed.detail ? `: ${status.failed.detail}` : ''}`);
  return parts.join('; ');
}

function runFor(state: ScheduleState, id: string): RunStatus | undefined {
  if (!state.runs) return undefined;
  if (id === SCHEDULE.historyId) return state.runs.history;
  if (id === SCHEDULE.packId) return state.runs.pack;
  return state.runs.files;
}

function ScheduleCard() {
  const [state, setState] = useState<ScheduleState>();
  const [environment, setEnvironment] = useState<Environment>();
  const [loadError, setLoadError] = useState<string>();
  const [choice, setChoice] = useState<ScheduleChoice>(DEFAULT_INTERVAL);
  const [customCrons, setCustomCrons] = useState<ScheduleCrons>(presetCrons(DEFAULT_INTERVAL));
  const [withFiles, setWithFiles] = useState(true);
  const [confirm, setConfirm] = useState<'save' | 'remove'>();
  const [isSaving, setIsSaving] = useState(false);

  const reload = useCallback(() => {
    Promise.all([loadScheduleState(), loadEnvironment()])
      .then(([nextState, nextEnvironment]) => {
        setLoadError(undefined);
        setState(nextState);
        setEnvironment(nextEnvironment);
        setChoice(presetFor(nextState.saved) ?? 'custom');
        setCustomCrons(savedCrons(nextState.saved));
        setWithFiles(nextState.saved.has(SCHEDULE.historyId) ? nextState.saved.has(SCHEDULE.filesId) : true);
      })
      .catch((error: unknown) => setLoadError(errorMessage(error)));
  }, []);

  useEffect(() => reload(), [reload]);

  const plan: SchedulePlan | undefined = environment && {
    crons: choice === 'custom' ? customCrons : presetCrons(choice),
    includePack: environment.includePack,
    filesDatasets: withFiles ? environment.fedDatasets : [],
  };
  const savedPlan: SchedulePlan | undefined =
    environment && state
      ? {
          crons: savedCrons(state.saved),
          includePack: environment.includePack,
          filesDatasets: state.saved.has(SCHEDULE.filesId) ? environment.fedDatasets : [],
        }
      : undefined;
  const drift = state && savedPlan ? scheduleDrift(state.saved, savedPlan, state.outsidePack) : [];
  const load = plan ? scheduleLoad(plan) : undefined;
  const frequent = plan ? frequentVolumeSearches(plan) : [];
  const isSetUp = (state?.saved.size ?? 0) > 0;
  const moving = (state?.outsidePack.size ?? 0) > 0;
  const outsideIds = [...(state?.outsidePack ?? [])].join(', ');

  const save = async () => {
    if (!state || !plan) return;
    setConfirm(undefined);
    setIsSaving(true);
    try {
      const result = await applySchedule(plan, state);
      if (result.packProblem === undefined && result.notDeleted.length > 0) {
        Toast.warning(
          `Schedule saved in the Search Pack ${SEARCH_PACK.id}, but Cribl Search did not delete the old saved searches outside it (${result.notDeleted.join('; ')}). Check them under Cribl Search → Saved searches.`,
        );
      } else if (result.packProblem === undefined) {
        Toast.success(`Schedule saved in the Search Pack ${SEARCH_PACK.id}. The Overview uses the results after the first run.`);
      } else {
        Toast.warning(`Schedule saved outside a Search Pack, because Cribl Search refused the Search Pack ${SEARCH_PACK.id}: ${result.packProblem}`);
      }
    } catch (error) {
      Toast.error(`Could not save the schedule: ${errorMessage(error)}`);
    } finally {
      setIsSaving(false);
      reload();
    }
  };

  const remove = async () => {
    if (!state) return;
    setConfirm(undefined);
    setIsSaving(true);
    try {
      await removeSchedule(state);
      Toast.success('Schedule removed. The Overview runs Searches only when you select Run Searches now.');
    } catch (error) {
      Toast.error(`Could not remove the schedule: ${errorMessage(error)}`);
    } finally {
      setIsSaving(false);
      reload();
    }
  };

  return (
    <Card>
      <Card.Header>
        <Card.Title>Scheduled refresh</Card.Title>
        <Card.Description>
          Saved searches in the App&apos;s Cribl Search Pack measure the volume on a schedule. Opening the App then reads their stored
          results instead of running Searches, and shows the view saved on the last visit right away.
        </Card.Description>
      </Card.Header>
      <Card.Content>
        {loadError ? (
          <Alert appearance="danger" title="Could not read the schedule">
            {loadError}
          </Alert>
        ) : !state || !environment ? (
          <Spinner aria-label="Loading the schedule" />
        ) : (
          <div className="stack">
            {isSetUp && (
              <Text variant="body-sm-normal" color="secondary" as="p">
                {state.inPack.size > 0
                  ? `In Cribl Search, these saved searches are in the Pack ${SEARCH_PACK.id} (Packs, a Preview feature).`
                  : 'These saved searches are outside a Search Pack.'}
              </Text>
            )}
            {isSetUp && (
              <ul className="plain-list stack">
                {[...state.saved.values()].map((entry) => (
                  <li key={entry.id} className="metric-body">
                    <Text variant="body-md-semibold" as="p">
                      {entry.name}
                    </Text>
                    <Text variant="body-sm-normal" color="secondary" as="p">
                      {`${entry.id}${state.inPack.has(entry.id) ? '' : ' (outside the Pack)'} · cron ${entry.schedule?.cronSchedule ?? 'none'} (UTC) · ${state.runsError ? `Runs unavailable: ${state.runsError}` : describeRun(runFor(state, entry.id))}`}
                    </Text>
                  </li>
                ))}
              </ul>
            )}
            {drift.length > 0 && (
              <Alert appearance="warning" title="The schedule is out of date">
                {`${drift.join(' ')} Save the schedule again to update it.`}
              </Alert>
            )}
            <SelectField
              label="Schedule"
              value={choice}
              onChange={(value) => {
                if (value === 'custom') {
                  if (choice !== 'custom') setCustomCrons(presetCrons(choice));
                  setChoice('custom');
                } else if (isInterval(value)) {
                  setChoice(value);
                }
              }}
              helperText="Presets run the volume Searches at that interval and the files Search daily at 02:20 UTC. Each volume run reads the last 91 days of Stream metrics: fewer runs use less Search capacity, and the Overview is as current as the latest run."
            >
              {SCHEDULE_INTERVALS.map((entry) => (
                <SelectField.Item key={entry.id} id={entry.id}>
                  {entry.label}
                </SelectField.Item>
              ))}
              <SelectField.Item id="custom">Custom cron per Search</SelectField.Item>
            </SelectField>
            <div>
              <div className="actions-row">
                <Switch aria-labelledby="small-file-detection" checked={withFiles} onChange={(event) => setWithFiles(event.target.checked)} />
                <Text id="small-file-detection" variant="body-md-semibold">
                  Small-file detection
                </Text>
              </div>
              <Text variant="body-sm-normal" color="secondary" as="p">
                {`A Search, daily unless you set its own cron, lists the files the ${environment.fedDatasets.length} Datasets with a Stream feed wrote in the last 24 hours and their stored size, without reading events, so the Overview can flag Datasets that write small files.`}
              </Text>
            </div>
            {choice === 'custom' && plan && (
              <div className="stack">
                <Text variant="body-sm-normal" color="secondary" as="p">
                  Five fields in UTC: minute, hour, day of month, month, day of week. For example, 5 */4 * * * runs at 5 minutes past every
                  fourth hour.
                </Text>
                {plannedKeys(plan).map((key) => {
                  const check = checkCron(customCrons[key]);
                  return (
                    <TextField
                      key={key}
                      label={`${SCHEDULED_SEARCHES[key].label} cron (UTC)`}
                      value={customCrons[key]}
                      onChange={(value) => setCustomCrons((current) => ({ ...current, [key]: value }))}
                      appearance={check.ok ? 'default' : 'danger'}
                      helperText={check.ok ? describeRuns(check.runsPerDay, check.everyDay) : check.error}
                    />
                  );
                })}
              </div>
            )}
            {frequent.length > 0 && (
              <Alert appearance="warning" title="Runs more than hourly">
                {`${frequent.map((key) => SCHEDULED_SEARCHES[key].label).join(' and ')} would run more than 24 times a day. Each run reads the last 91 days of Stream metrics and uses Search capacity.`}
              </Alert>
            )}
            <div className="actions-row">
              <Button variant="primary" onClick={() => setConfirm('save')} pending={isSaving} disabled={!load}>
                {isSetUp ? 'Save schedule' : 'Set up schedule'}
              </Button>
              {(isSetUp || state.packInstalled) && (
                <Button variant="secondary" appearance="danger" onClick={() => setConfirm('remove')} disabled={isSaving}>
                  Remove schedule
                </Button>
              )}
            </div>
          </div>
        )}
      </Card.Content>
      <Modal
        isOpen={confirm === 'save'}
        onIsOpenChange={(open) => !open && setConfirm(undefined)}
        title={moving ? 'Move the scheduled Searches into a Search Pack?' : isSetUp ? 'Update the scheduled Searches?' : 'Create scheduled Searches?'}
        confirmButtonText={moving ? 'Move and save' : isSetUp ? 'Save schedule' : 'Create'}
        cancelButtonText="Cancel"
        onConfirm={() => void save()}
      >
        <div className="stack">
          <Text as="p">
            {`This saves ${plan ? plannedSearches(plan).length : 0} scheduled searches in the Cribl Search Pack ${SEARCH_PACK.id}${state?.packInstalled ? '' : ', which it creates first'}, ${load ? `${load.everyDay ? 'about' : 'up to'} ${load.runsPerDay} runs a day` : 'on the crons below'}. They run as you, read stored data, use Search capacity, and keep their last ${SCHEDULE.keepLastN} results. They change nothing else.`}
          </Text>
          {moving && (
            <Text as="p">
              {`The App's saved searches outside the Pack (${outsideIds}) are created again in it with the same IDs, and deleted outside it with their stored results once the Pack holds the schedule. Packs are a Preview feature in Cribl Search: if Cribl refuses the Pack or the first saved search in it, the saved searches stay outside it.`}
            </Text>
          )}
          {(state?.inPack.size ?? 0) > 0 && (
            <Text as="p">
              A saved search in the Pack that Cribl cannot update because its scheduler job is missing (version 1.2.10 moved them there
              that way) is moved back out, created again in the Pack, and then deleted outside it.
            </Text>
          )}
          <ul className="numbered-list">
            {plan &&
              plannedSearches(plan).map((search) => (
                <li key={search.id}>
                  <Text variant="body-sm-normal">{`${search.name} (${search.id}), cron ${search.schedule?.cronSchedule ?? ''} UTC`}</Text>
                </li>
              ))}
          </ul>
        </div>
      </Modal>
      <Modal
        isOpen={confirm === 'remove'}
        onIsOpenChange={(open) => !open && setConfirm(undefined)}
        title="Remove the scheduled Searches?"
        footer={
          <div className="actions-row actions-row--end">
            <Button variant="secondary" onClick={() => setConfirm(undefined)}>
              Cancel
            </Button>
            <Button variant="primary" appearance="danger" onClick={() => void remove()}>
              Remove schedule
            </Button>
          </div>
        }
      >
        <Text as="p">
          {`This deletes the App's saved searches (${[...(state?.saved.keys() ?? [])].join(', ') || 'none'}) and their stored results${state?.packInstalled ? `, then the Search Pack ${SEARCH_PACK.id}` : ''}. The Overview keeps the view saved on the last visit and runs Searches when you select Run Searches now.`}
        </Text>
      </Modal>
    </Card>
  );
}

type RateChoice = (typeof CREDIT_RATE_PRESETS)[number]['id'] | 'custom';

const ratePresetFor = (rate: number): RateChoice => CREDIT_RATE_PRESETS.find((preset) => preset.rate === rate)?.id ?? 'custom';

/** Keyed on the saved rate, so it starts over from the saved value whenever that changes. */
function CostCard() {
  const { preferences, save } = usePreferences();
  const [choice, setChoice] = useState<RateChoice>(ratePresetFor(preferences.creditsPerGbMonth));
  const [custom, setCustom] = useState(preferences.creditsPerGbMonth);
  const [isSaving, setIsSaving] = useState(false);

  const rate = choice === 'custom' ? custom : (CREDIT_RATE_PRESETS.find((preset) => preset.id === choice)?.rate ?? custom);

  const submit = async () => {
    setIsSaving(true);
    try {
      await save({ creditsPerGbMonth: rate });
      Toast.success('Storage rate saved.');
    } catch (error) {
      Toast.error(`Could not save the rate: ${errorMessage(error)}`);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Card>
      <Card.Header>
        <Card.Title>Storage cost rate</Card.Title>
        <Card.Description>
          Converts stored size into estimated credits per month on the Overview and Dataset pages. Use your contracted rate if it differs
          from the list rate; FinOps Center shows actual usage.
        </Card.Description>
      </Card.Header>
      <Card.Content>
        <div className="stack">
          <RadioGroup name="credit-rate" layout="vertical" value={choice} onChange={(event) => setChoice(event.target.value as RateChoice)}>
            {CREDIT_RATE_PRESETS.map((preset) => (
              <Radio key={preset.id} value={preset.id}>
                {`${preset.label}: ${preset.rate} credits per GB per month`}
              </Radio>
            ))}
            <Radio value="custom">Custom rate</Radio>
          </RadioGroup>
          {choice === 'custom' && (
            <NumberField label="Credits per GB per month" value={custom} min={0} max={100} step={0.001} onChange={setCustom} />
          )}
          <div className="actions-row">
            <Button variant="primary" onClick={() => void submit()} pending={isSaving} disabled={!isValidRate(rate) || rate === preferences.creditsPerGbMonth}>
              Save rate
            </Button>
          </div>
        </div>
      </Card.Content>
    </Card>
  );
}

export function PreferencesTab() {
  const { preferences } = usePreferences();
  return (
    <div className="stack">
      <ScheduleCard />
      <CostCard key={preferences.creditsPerGbMonth} />
    </div>
  );
}
