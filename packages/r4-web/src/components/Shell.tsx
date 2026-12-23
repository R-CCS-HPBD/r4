import { useState, type ChangeEvent, type ReactNode } from "react";
import { getSelectedProject, setSelectedProject } from "../companion/project";

export function Shell({ title, children }: { title: string; children: ReactNode }) {
  const [projectId, setProjectId] = useState(getSelectedProject);

  const changeProject = (event: ChangeEvent<HTMLInputElement>) => {
    const nextProjectId = event.target.value;
    setSelectedProject(nextProjectId);
    setProjectId(nextProjectId);
  };

  return (
    <div style={styles.shell}>
      <header style={styles.header}>
        <h1 style={styles.title}>{title}</h1>
        <div style={styles.projectSwitcher}>
          <label htmlFor="project-selector" style={styles.projectLabel}>Project</label>
          <input
            id="project-selector"
            value={projectId}
            onChange={changeProject}
            autoComplete="off"
            style={styles.projectInput}
          />
        </div>
      </header>
      <main style={styles.main}>{children}</main>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  shell: {
    minHeight: "100vh",
    backgroundColor: "#0f172a",
    color: "#e2e8f0",
  },
  header: {
    padding: "1rem 2rem",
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
  projectSwitcher: {
    display: "flex",
    alignItems: "center",
    gap: "0.5rem",
  },
  projectLabel: {
    color: "#cbd5e1",
    fontSize: "0.875rem",
  },
  projectInput: {
    width: "12rem",
    padding: "0.375rem 0.5rem",
    border: "1px solid #475569",
    borderRadius: "4px",
    backgroundColor: "#0f172a",
    color: "#e2e8f0",
  },
  main: {
    padding: "2rem",
  },
};
