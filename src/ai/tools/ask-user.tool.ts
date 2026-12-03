import { z } from 'zod';
import {
  userQuestionAnswerSchema,
  userQuestionsSchema,
} from '../../shared/chat-contracts';

export const askUserToolInputSchema = z.object({
  questions: userQuestionsSchema,
});

export const askUserToolOutputSchema = z.object({
  answers: z.array(userQuestionAnswerSchema).max(8),
});
