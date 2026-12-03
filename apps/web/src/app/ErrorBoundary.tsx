import { Component, type ReactNode } from "react";
import { t } from "../i18n/t";

/** Generic fallback only: nothing from the error is rendered or logged, as it may carry view content (WC5). */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? <p role="alert" className="p-4">{t("error.generic")}</p> : this.props.children;
  }
}
