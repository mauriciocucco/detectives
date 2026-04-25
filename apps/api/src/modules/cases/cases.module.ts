import { Module } from "@nestjs/common";

import { DatabaseModule } from "../database/database.module";
import { CasesController } from "./cases.controller";
import { CasesRepository } from "./cases.repository";
import { CasesService } from "./cases.service";

@Module({
  imports: [DatabaseModule],
  controllers: [CasesController],
  providers: [CasesRepository, CasesService],
  exports: [CasesService],
})
export class CasesModule {}
