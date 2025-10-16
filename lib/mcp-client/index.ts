import { OpenAI } from "openai";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {GoogleGenAI, mcpToTool} from '@google/genai';
 
 
import dotenv from "dotenv";
import path from "path";
 
dotenv.config();
 
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const MODEL_NAME = "gpt-4o-mini";
 
if (!OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is not set");
 
const openai = new OpenAI({
  apiKey: OPENAI_API_KEY,
});
const mcp = new Client({ name: "nextjs-mcp-client", version: "1.0.0" });
 
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let tools: any[] = [];
 
let connected = false;
 
export async function initMCP() {
  if (connected) return;

  const transport = new StreamableHTTPClientTransport(
    new URL("http://localhost:8080/mcp"),
  )
 
  await mcp.connect(transport);
 
  const toolsResult = await mcp.listTools();
  tools = toolsResult.tools.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  }));
 
  connected = true;
  console.log(
    "MCP Connected with tools:",
    tools.map((t) => t.function.name),
  );
}
 
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function executeToolCall(toolCall: any) {
  const toolName = toolCall.function.name;
  const toolArgs = JSON.parse(toolCall.function.arguments || "{}");
 
  const result = await mcp.callTool({
    name: toolName,
    arguments: toolArgs,
  });
 
  return {
    id: toolCall.id,
    name: toolName,
    arguments: toolArgs,
    result: result.content,
  };
}
 
// Recursive function to handle multiple rounds of tool calls
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function executeRecursiveToolCalls(
  messages: OpenAI.ChatCompletionMessageParam[],
  allToolCalls: any[] = [],
  allToolResponses: any[] = [],
  maxDepth = 20,
  currentDepth = 0
): Promise<{ reply: string; toolCalls: any[]; toolResponses: any[] }> {
 
  // Prevent infinite recursion
  if (currentDepth >= maxDepth) {
    console.log(`Max recursion depth (${maxDepth}) reached`);
    const finalResponse = await openai.chat.completions.create({
      model: MODEL_NAME,
      messages,
    });
    return {
      reply: finalResponse.choices[0].message.content || "",
      toolCalls: allToolCalls,
      toolResponses: allToolResponses,
    };
  }
 
  const response = await openai.chat.completions.create({
    model: MODEL_NAME,
    max_tokens: 1000,
    messages,
    tools,
  });
 
  const replyMessage = response.choices[0].message;
  const toolCalls = replyMessage.tool_calls || [];
 
  console.log(`Recursion depth ${currentDepth} - AI Reply:`, replyMessage.content);
  console.log(`Recursion depth ${currentDepth} - Tool calls:`, toolCalls);
 
  // If no tool calls, we're done
  if (toolCalls.length === 0) {
    return {
      reply: replyMessage.content || "",
      toolCalls: allToolCalls,
      toolResponses: allToolResponses,
    };
  }
 
  // Execute current round of tool calls
  const currentToolResponses = [];
 
  for (const toolCall of toolCalls) {
    const toolResponse = await executeToolCall(toolCall);
    currentToolResponses.push(toolResponse);
    allToolCalls.push(toolCall);
    allToolResponses.push(toolResponse);
 
    // Add assistant message with tool call
    messages.push({
      role: "assistant",
      content: replyMessage.content,
      tool_calls: [toolCall],
    });
 
    // Add tool response
    messages.push({
      role: "tool",
      content: toolResponse.result as string,
      tool_call_id: toolCall.id,
    });
  }
 
  // Recursively continue to see if AI wants to make more tool calls
  return await executeRecursiveToolCalls(
    messages,
    allToolCalls,
    allToolResponses,
    maxDepth,
    currentDepth + 1
  );
}
 
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function processQuery(messagesInput: any[]) {
  const messages: OpenAI.ChatCompletionMessageParam[] = [
    {
      role: "system",
      content: `You are an expert SQL assistant that can make multiple tool calls as needed:
       
        For database queries:
        1. First call 'tableSchema' tool to get database structure 
        2. Then call 'tableSchemaDescription' to get the description of tables
        3. Then call 'tableColumnsDescription' to get the description of columns of required tables
        4. Then call 'query' tool with SQL based on the schema
        5. You can make additional queries if the first results require follow-up analysis
        6. Continue until you have all information needed to answer the user's question

        Important rules:
        - Only SELECT queries are allowed, no updates
        - You can call tools multiple times in sequence
        - Return final response in structured natural language format
        - If the query doesn't need database access, don't use any tools
       
        Available tools:\n${tools.map((t: any) => `- ${t.function.name}: ${t.function.description || ""}`).join("\n")}
       
        Work through the user's request step by step, making tool calls as needed.`,
    },
    ...messagesInput,
  ];
 
  return await executeRecursiveToolCalls(messages);
}