import { Alert } from '@capra/core';
import type { LoadProblem } from '../../data/monitor';

export function LoadProblems({ problems, title }: { problems: LoadProblem[]; title: string }) {
  if (problems.length === 0) return null;
  const forbidden = problems.some((problem) => problem.forbidden);
  return (
    <Alert appearance="warning" title={title}>
      <ul className="plain-list">
        {problems.map((problem) => (
          <li key={problem.scope}>
            <strong>{problem.scope}:</strong> {problem.message}
          </li>
        ))}
      </ul>
      {forbidden && (
        <p>
          Some calls were denied. Check that the installed App version is the latest and that an admin approved its permissions. If
          Strict mode is on for this App, it can only call the paths in its policies.yml, whatever your own role.
        </p>
      )}
    </Alert>
  );
}
