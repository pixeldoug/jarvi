import { Request, Response } from 'express';
import * as chatHistoryService from '../services/chatHistoryService';
import { CHAT_ID_MAX_LENGTH } from '../services/chatHistoryService';
import { sendError } from '../i18n/http';

// ---------------------------------------------------------------------------
// Chats — the user's conversation history. JSON contract in
// services/chatHistoryService.ts (mirrored by the web's lib/chatsApi.ts).
// Conversations are recorded by POST /api/ai/chat, not created here.
// ---------------------------------------------------------------------------

/** The `:id` param, or null when it can't be a conversation id. */
function chatIdParam(req: Request): string | null {
  const { id } = req.params;
  return typeof id === 'string' && id.length > 0 && id.length <= CHAT_ID_MAX_LENGTH ? id : null;
}

export const getChats = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }
    res.json(await chatHistoryService.listConversations(userId));
  } catch (error) {
    console.error('Error fetching chats:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

export const getChat = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }
    const id = chatIdParam(req);
    const conversation = id ? await chatHistoryService.getConversation(id, userId) : null;
    if (!conversation) {
      sendError(res, req, 404, 'CHAT_NOT_FOUND', 'errors.chats.notFound');
      return;
    }
    res.json(conversation);
  } catch (error) {
    console.error('Error fetching chat:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

export const deleteChat = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }
    const id = chatIdParam(req);
    if (!id || !(await chatHistoryService.deleteConversation(id, userId))) {
      sendError(res, req, 404, 'CHAT_NOT_FOUND', 'errors.chats.notFound');
      return;
    }
    res.json({ id });
  } catch (error) {
    console.error('Error deleting chat:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};
