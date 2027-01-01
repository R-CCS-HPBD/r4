import type { ReactNode } from "react";
import { ProjectPicker } from "./ProjectPicker";

export function Shell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="r4-shell" style={styles.shell}>
      <header className="r4-shell-header" style={styles.header}>
        <h1 style={styles.title}>{title}</h1>
        <ProjectPicker />
      </header>
      <main className="r4-shell-main">{children}</main>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  shell: {
    backgroundColor: "#0f172a",
    color: "#e2e8f0",
  },
  header: {
    borderBottom: "1px solid #334155",
    backgroundColor: "#1e293b",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "1rem",
  },
  title: {
    margin: 0,
    fontSize: "1.25rem",
    fontWeight: 600,
  },
};
