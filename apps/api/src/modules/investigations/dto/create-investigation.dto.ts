import { IsNotEmpty, IsString } from "class-validator";

export class CreateInvestigationDto {
  @IsString()
  @IsNotEmpty()
  caseId!: string;
}

