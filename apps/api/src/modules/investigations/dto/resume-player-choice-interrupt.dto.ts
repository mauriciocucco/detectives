import { IsNotEmpty, IsString, MaxLength } from "class-validator";

export class ResumePlayerChoiceInterruptDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  choiceId!: string;
}
