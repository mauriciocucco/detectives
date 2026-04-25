import { IsNotEmpty, IsString, MaxLength } from "class-validator";

export class ResumeAccusationReviewInterruptDto {
  @IsString()
  @IsNotEmpty()
  suspectId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1_000)
  rationale!: string;
}
