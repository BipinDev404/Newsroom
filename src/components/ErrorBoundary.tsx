import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = { hasError: false };

  public static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  public componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Newsroom error:', error, info);
  }

  public render() {
    if (this.state.hasError) {
      return (
        <main className="mx-auto max-w-2xl px-5 py-16 text-neutral-900 dark:text-neutral-100">
          <h1 className="text-2xl font-bold tracking-tight">Newsroom</h1>
          <p className="mt-6 text-sm text-neutral-600 dark:text-neutral-400">
            Something went wrong while displaying the page.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-4 text-sm font-medium text-blue-700 underline underline-offset-4 dark:text-blue-400"
          >
            Reload
          </button>
        </main>
      );
    }

    return this.props.children;
  }
}
