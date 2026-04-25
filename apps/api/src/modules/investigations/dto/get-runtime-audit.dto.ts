import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from "class-validator";

export class GetRuntimeAuditDto {
  @IsIn(["input", "loop", "update", "fork"])
  @IsOptional()
  source?: "input" | "loop" | "update" | "fork";

  @IsInt()
  @IsOptional()
  @Min(0)
  step?: number;

  @IsString()
  @IsOptional()
  @MaxLength(200)
  checkpointId?: string;

  @IsString()
  @IsOptional()
  @MaxLength(120)
  checkpointNs?: string;

  @IsString()
  @IsOptional()
  @MaxLength(200)
  beforeCheckpointId?: string;

  @IsString()
  @IsOptional()
  @MaxLength(120)
  compareToCheckpointNs?: string;

  @IsString()
  @IsOptional()
  @MaxLength(200)
  compareToCheckpointId?: string;

  @IsInt()
  @IsOptional()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsBoolean()
  @IsOptional()
  includeCaseTelemetry?: boolean;

  @IsInt()
  @IsOptional()
  @Min(1)
  @Max(25)
  caseHistoryLimit?: number;
}
