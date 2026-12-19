import React from 'react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  public state: State = {
    hasError: false,
    message: '',
  };

  public static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error.message || 'An unexpected error occurred.',
    };
  }

  public componentDidCatch(error: Error): void {
    console.error('Application ErrorBoundary caught:', error);
  }

  public render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#0B0F17] text-slate-100 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-[#131B29] border border-slate-800 rounded-xl p-6 space-y-4">
            <h2 className="font-display text-xl font-bold text-white">Session Interrupted</h2>
            <p className="text-sm text-slate-400">
              A connection or permission issue occurred while syncing your account state.
            </p>
            <div className="bg-[#0B0F17] border border-slate-800 rounded-lg p-3 text-xs font-mono-tabular text-rose-400 break-words max-h-32 overflow-y-auto">
              {this.state.message}
            </div>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full py-2.5 px-4 bg-rose-600 hover:bg-rose-500 text-white text-sm font-semibold rounded-lg transition-colors"
            >
              Reload Flight Deck
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
