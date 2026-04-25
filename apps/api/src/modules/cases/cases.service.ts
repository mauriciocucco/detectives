import { Injectable, NotFoundException } from "@nestjs/common";
import { getCaseDefinition, listCases } from "@detectives/case-engine";
import { CaseDefinition, CaseSummary } from "@detectives/contracts";

import { CasesRepository } from "./cases.repository";
import { attachCaseMediaUrls } from "../media/media-url";

@Injectable()
export class CasesService {
  constructor(private readonly casesRepository: CasesRepository) {}

  async listCases(): Promise<CaseSummary[]> {
    if (this.casesRepository.isEnabled()) {
      return this.casesRepository.listCaseSummaries();
    }

    return listCases();
  }

  async getCaseById(caseId: string): Promise<CaseSummary> {
    if (this.casesRepository.isEnabled()) {
      const caseSummary = await this.casesRepository.getCaseSummary(caseId);

      if (!caseSummary) {
        throw new NotFoundException(`Case ${caseId} was not found.`);
      }

      return caseSummary;
    }

    const caseSummary = listCases().find((entry) => entry.id === caseId);

    if (!caseSummary) {
      throw new NotFoundException(`Case ${caseId} was not found.`);
    }

    return caseSummary;
  }

  async getCaseDefinition(caseId: string): Promise<CaseDefinition> {
    if (this.casesRepository.isEnabled()) {
      const caseDefinition = await this.casesRepository.getCaseDefinition(caseId);

      if (!caseDefinition) {
        throw new NotFoundException(`Case ${caseId} was not found.`);
      }

      return attachCaseMediaUrls(caseDefinition);
    }

    try {
      return attachCaseMediaUrls(getCaseDefinition(caseId));
    } catch {
      throw new NotFoundException(`Case ${caseId} was not found.`);
    }
  }
}
