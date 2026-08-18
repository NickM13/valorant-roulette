import { Router, type Request, type Response } from "express";
import { ApiError } from "../apiError";
import * as retakeManager from "../retakeManager";
import type {
  AssignTeamRequest,
  CreateRetakeSessionRequest,
  CreateRetakeSessionResponse,
  JoinRetakeSessionRequest,
  JoinRetakeSessionResponse,
  RetakeAuthRequest,
  RetakePickAgentRequest,
  VoteMapRequest,
} from "../../shared/types";

export const retakeRouter = Router();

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

retakeRouter.post(
  "/",
  asyncRoute((req, res) => {
    const body = req.body as CreateRetakeSessionRequest;
    const { code, playerId, token, state } = retakeManager.createSession(body?.name);
    const response: CreateRetakeSessionResponse = { code, playerId, token, state };
    res.status(201).json(response);
  })
);

retakeRouter.get(
  "/:code/state",
  asyncRoute((req, res) => {
    const code = String(req.params.code).toUpperCase();
    const playerId = String(req.query.playerId ?? "");
    const token = String(req.query.token ?? "");
    const state = retakeManager.getState(code, playerId, token);
    res.json(state);
  })
);

retakeRouter.post(
  "/:code/join",
  asyncRoute((req, res) => {
    const body = req.body as JoinRetakeSessionRequest;
    const code = String(req.params.code).toUpperCase();
    const { playerId, token, state } = retakeManager.joinSession(code, body?.name);
    const response: JoinRetakeSessionResponse = { playerId, token, state };
    res.status(201).json(response);
  })
);

retakeRouter.post(
  "/:code/teams/assign",
  asyncRoute((req, res) => {
    const body = req.body as AssignTeamRequest;
    const code = String(req.params.code).toUpperCase();
    const state = retakeManager.assignTeam(code, body?.playerId, body?.token, body?.targetPlayerId, body?.team);
    res.json(state);
  })
);

retakeRouter.post(
  "/:code/teams/randomize",
  asyncRoute((req, res) => {
    const body = req.body as RetakeAuthRequest;
    const code = String(req.params.code).toUpperCase();
    const state = retakeManager.randomizeTeams(code, body?.playerId, body?.token);
    res.json(state);
  })
);

retakeRouter.post(
  "/:code/teams/confirm",
  asyncRoute((req, res) => {
    const body = req.body as RetakeAuthRequest;
    const code = String(req.params.code).toUpperCase();
    const state = retakeManager.confirmTeams(code, body?.playerId, body?.token);
    res.json(state);
  })
);

retakeRouter.post(
  "/:code/vote",
  asyncRoute((req, res) => {
    const body = req.body as VoteMapRequest;
    const code = String(req.params.code).toUpperCase();
    const state = retakeManager.voteMap(code, body?.playerId, body?.token, body?.mapId);
    res.json(state);
  })
);

retakeRouter.post(
  "/:code/reroll",
  asyncRoute((req, res) => {
    const body = req.body as RetakeAuthRequest;
    const code = String(req.params.code).toUpperCase();
    const state = retakeManager.rerollDraft(code, body?.playerId, body?.token);
    res.json(state);
  })
);

retakeRouter.post(
  "/:code/pick",
  asyncRoute((req, res) => {
    const body = req.body as RetakePickAgentRequest;
    const code = String(req.params.code).toUpperCase();
    const state = retakeManager.pickAgent(code, body?.playerId, body?.token, body?.agentId);
    res.json(state);
  })
);
