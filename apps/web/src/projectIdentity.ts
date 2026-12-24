import type { ProjectIconColor } from "@t3tools/contracts/project";
import { deriveProjectIconColor } from "@t3tools/shared/projectAccentColor";
import { projectMonogram } from "@t3tools/shared/projectMonogram";

export interface ProjectIdentity {
  readonly monogram: string;
  readonly color: ProjectIconColor;
}

export function deriveProjectIdentity(projectName: string): ProjectIdentity {
  return {
    monogram: projectMonogram(projectName),
    color: deriveProjectIconColor(projectName),
  };
}
