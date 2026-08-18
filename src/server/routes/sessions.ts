import { Router, type Request, type Response } from "express";
import { ApiError } from "../apiError";
import * as sessionManager from "../sessionManager";
import type {
  CreateSessionRequest,
  CreateSessionResponse,
  JoinSessionRequest,
  JoinSessionResponse,
  PickAgentRequest,
  StartDraftRequest,
} from "../../shared/types";

export const sessionsRouter = Router();

function asyncRoute(handler: (req: Request, res: Response) => void) {
  return (req: Request, res: Response) => {
    try {
      handler(req, res);
    } catch (err) {
      if (err instanceof ApiError) {
        res.status(err.status).json({ error: err.message });
      } else {
        console.error(err);
        res.status(500).json({ error: "Something went wrong." });
      }
    }
  };
}

sessionsRouter.post(
  "/",
  asyncRoute((req, res) => {
    const body = req.body as CreateSessionRequest;
    const { code, playerId, token, state } = sessionManager.createSession(body?.name);
    const response: CreateSessionResponse = { code, playerId, token, state };
    res.status(201).json(response);
  })
);

sessionsRouter.get(
  "/:code/state",
  asyncRoute((req, res) => {
    const state = sessionManager.getState(String(req.params.code).toUpperCase());
    res.json(state);
  })
);

sessionsRouter.post(
  "/:code/join",
  asyncRoute((req, res) => {
    const body = req.body as JoinSessionRequest;
    const code = String(req.params.code).toUpperCase();
    const { playerId, token, state } = sessionManager.joinSession(code, body?.name);
    const response: JoinSessionResponse = { playerId, token, state };
    res.status(201).json(response);
  })
);

sessionsRouter.post(
  "/:code/start",
  asyncRoute((req, res) => {
    const body = req.body as StartDraftRequest;
    const code = String(req.params.code).toUpperCase();
    const state = sessionManager.startDraft(code, body?.playerId, body?.token);
    res.json(state);
  })
);

sessionsRouter.post(
  "/:code/restart",
  asyncRoute((req, res) => {
    const body = req.body as StartDraftRequest;
    const code = String(req.params.code).toUpperCase();
    const state = sessionManager.restartDraft(code, body?.playerId, body?.token);
    res.json(state);
  })
);

sessionsRouter.post(
  "/:code/pick",
  asyncRoute((req, res) => {
    const body = req.body as PickAgentRequest;
    const code = String(req.params.code).toUpperCase();
    const state = sessionManager.pickAgent(code, body?.playerId, body?.token, body?.agentId);
    res.json(state);
  })
);
