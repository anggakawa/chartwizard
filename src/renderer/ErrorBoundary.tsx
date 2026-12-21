import { Component, type ErrorInfo, type ReactNode } from 'react';

type Props = { children: ReactNode };
type State = { error: Error | null };

/** Catches uncaught renderer errors so the window never turns blank without a recovery action. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Uncaught renderer error:', error, info.componentStack);
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    const message = this.state.error.message || String(this.state.error);
    return (
      <div
        role="alert"
        style={{
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
          gap: 12, height: '100%', padding: 24, background: 'var(--bg)', color: 'var(--text)', textAlign: 'center',
        }}
      >
        <h2 style={{ margin: 0, fontSize: 16, color: 'var(--text-strong)' }}>Something went wrong</h2>
        <pre
          style={{
            margin: 0, maxWidth: 640, maxHeight: 180, overflow: 'auto', padding: '10px 14px',
            borderRadius: 'var(--radius)', background: 'var(--panel)', border: '1px solid var(--border)',
            color: 'var(--muted)', fontSize: 12, textAlign: 'left', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
          }}
        >
          {message}
        </pre>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            onClick={() => this.setState({ error: null })}
            style={{
              padding: '6px 14px', borderRadius: 'var(--radius)', border: '1px solid var(--border)',
              background: 'var(--panel)', color: 'var(--text-strong)', cursor: 'pointer',
            }}
          >
            Try again
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              padding: '6px 14px', borderRadius: 'var(--radius)', border: 'none',
              background: 'var(--accent)', color: 'var(--on-accent)', cursor: 'pointer',
            }}
          >
            Reload window
          </button>
        </div>
      </div>
    );
  }
}
