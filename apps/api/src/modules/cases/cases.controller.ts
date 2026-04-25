import { Controller, Get, Param } from "@nestjs/common";
import { CaseSummary } from "@detectives/contracts";

import { CasesService } from "./cases.service";

@Controller({
  path: "cases",
  version: "1",
})
export class CasesController {
  constructor(private readonly casesService: CasesService) {}

  @Get()
  listCases(): Promise<CaseSummary[]> {
    return this.casesService.listCases();
  }

  @Get(":caseId")
  getCaseById(@Param("caseId") caseId: string): Promise<CaseSummary> {
    return this.casesService.getCaseById(caseId);
  }
}
