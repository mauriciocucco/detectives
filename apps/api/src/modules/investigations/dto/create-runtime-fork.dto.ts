import { IsOptional, IsString, MaxLength } from "class-validator";

export class CreateRuntimeForkDto {
  @IsString()
  @IsOptional()
  @MaxLength(200)
  checkpointId?: string;

  @IsString()
  @IsOptional()
  @MaxLength(120)
  sourceCheckpointNs?: string;
}
