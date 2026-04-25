import { ArrayMaxSize, IsArray, IsOptional, IsString, MaxLength } from "class-validator";

export class PruneRuntimeForksDto {
  @IsArray()
  @IsOptional()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  keepCheckpointNs?: string[];
}
