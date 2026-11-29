import request from "supertest";
import { createApp } from "../src/app";

export const app = createApp();

export async function registerOrg(name = "Test Org", email = "owner@test.local", password = "password123") {
  const res = await request(app).post("/api/auth/register").send({ orgName: name, name: "Owner", email, password });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { user: any; accessToken: string; refreshToken: string; sessionId: string };
}

export function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}
