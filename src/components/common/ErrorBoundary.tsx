import React, { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { monitoringService } from '../../services/monitoringService';

interface Props {
  children: ReactNode;
  fallbackTitle?: string;
  compact?: boolean;
  onReset?: () => void;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    monitoringService.recordEvent('runtime', 'error', 'ERROR_BOUNDARY_CAUGHT', error?.message || 'Unknown runtime error', {
      path: errorInfo?.componentStack?.split('\n')[1]?.trim().slice(0, 120) || null,
    });
    console.error('[ErrorBoundary] Caught runtime exception:', error, errorInfo);
  }

  private handleReset = () => {
    this.setState({ hasError: false, error: null });
    if (this.props.onReset) {
      this.props.onReset();
      return;
    }
    if (!this.props.compact && typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  public render() {
    if (this.state.hasError) {
      if (this.props.compact) {
        return (
          <div className="bg-white border border-red-200 rounded-2xl p-6 sm:p-8 text-center space-y-3 shadow-xs my-4">
            <div className="w-11 h-11 rounded-xl bg-red-50 border border-red-200 text-red-600 flex items-center justify-center mx-auto">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <h2 className="text-base font-black text-gray-950">
              {this.props.fallbackTitle || 'Module Recovery'}
            </h2>
            <p className="text-xs text-gray-600 max-w-md mx-auto leading-relaxed">
              This section encountered an unexpected display error. Your session and clinical records remain safely intact.
            </p>
            {this.state.error?.message && (
              <div className="max-w-md mx-auto p-2.5 rounded-xl bg-gray-50 border border-gray-200 text-left font-mono text-[11px] text-gray-700 max-h-20 overflow-y-auto">
                {this.state.error.message}
              </div>
            )}
            <div className="pt-1">
              <button
                type="button"
                onClick={this.handleReset}
                className="inline-flex items-center justify-center gap-2 py-2 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs shadow-xs transition-colors cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Recover Module</span>
              </button>
            </div>
          </div>
        );
      }

      return (
        <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4 font-sans text-gray-900">
          <div className="max-w-md w-full bg-white border border-gray-200 rounded-3xl p-6 sm:p-8 text-center space-y-4 shadow-md">
            <div className="w-14 h-14 rounded-2xl bg-red-50 border border-red-200 text-red-600 flex items-center justify-center mx-auto shadow-xs">
              <AlertTriangle className="w-7 h-7" />
            </div>
            <h2 className="text-xl font-black text-gray-950">
              {this.props.fallbackTitle || 'Session Recovered'}
            </h2>
            <p className="text-xs text-gray-600 leading-relaxed">
              An unexpected display issue occurred. Your clinical data and session remain safely preserved. Click below to continue without losing your place.
            </p>
            {this.state.error?.message && (
              <div className="p-3 rounded-xl bg-gray-50 border border-gray-200 text-left font-mono text-[11px] text-gray-700 max-h-24 overflow-y-auto">
                {this.state.error.message}
              </div>
            )}
            <div className="pt-2">
              <button
                type="button"
                onClick={this.handleReset}
                className="w-full inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs shadow-sm transition-colors cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                <span>Reload Page & Continue</span>
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
