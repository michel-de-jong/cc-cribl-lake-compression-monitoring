import { Alert } from '@capra/core';
import { Component, type ReactNode } from 'react';

type Props = { children: ReactNode };
type State = { error: Error | undefined };

/** Keeps a crashing page from blanking the whole App. Remount it (via `key`) to reset after navigation. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: undefined };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="page-body">
        <Alert appearance="danger" title="This page failed to render">
          {`${this.state.error.message} Reload the App or open another page. If it keeps happening, report this message.`}
        </Alert>
      </div>
    );
  }
}
