import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import { initializeAppearanceOnBoot } from './theme/themeEngine';

interface ErrorBoundaryState {
  error: Error | null;
}

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="min-h-[100dvh] w-full flex flex-col items-center justify-center p-6 text-center bg-[var(--theme-base)] text-[var(--theme-text)]">
          <div className="max-w-md rounded-[22px] p-6 surface-bento space-y-3">
            <h1 className="text-base font-bold">工作站视图遇到渲染异常</h1>
            <p className="text-xs opacity-70 break-all">
              {this.state.error.message || '未知错误'}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-full btn-harmony-primary text-xs font-semibold cursor-pointer"
            >
              重新加载工作站
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const rootEl = document.getElementById('root') as HTMLElement;
const isDesktopLyricWindow =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('window') === 'desktop-lyric';

function renderLoadFailure(err: unknown) {
  ReactDOM.createRoot(rootEl).render(
    <div className="min-h-[100dvh] w-full flex items-center justify-center p-6 text-center bg-[var(--theme-base)] text-[var(--theme-text)]">
      <div className="max-w-md rounded-[22px] p-6 surface-bento space-y-3">
        <h1 className="text-base font-bold">模块加载失败</h1>
        <p className="text-xs opacity-70">{String(err)}</p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="px-4 py-2 rounded-full btn-harmony-primary text-xs font-semibold cursor-pointer"
        >
          重试加载
        </button>
      </div>
    </div>
  );
}

if (isDesktopLyricWindow) {
  document.documentElement.classList.add('desktop-lyric-window');
  import('./components/DesktopLyricStandaloneWindow')
    .then(({ DesktopLyricStandaloneWindow }) => {
      ReactDOM.createRoot(rootEl).render(
        <React.StrictMode>
          <RootErrorBoundary>
            <DesktopLyricStandaloneWindow />
          </RootErrorBoundary>
        </React.StrictMode>
      );
    })
    .catch(renderLoadFailure);
} else {
  initializeAppearanceOnBoot();
  import('./App')
    .then(({ App }) => {
      ReactDOM.createRoot(rootEl).render(
        <React.StrictMode>
          <RootErrorBoundary>
            <App />
          </RootErrorBoundary>
        </React.StrictMode>
      );
    })
    .catch(renderLoadFailure);
}
