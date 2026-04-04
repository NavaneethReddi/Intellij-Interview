const CHAT_MODEL = "gpt-4o-mini";

function truncateText(text, maxChars = 12000) {
  if (text.length <= maxChars) {
    return text;
  }
  return text.slice(0, maxChars) + "\n\n[Document truncated for length]";
}

async function openaiRequest(path, payload, apiKey, baseUrl) {
  const url = `${baseUrl}${path}`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const details = await response.text();
    throw new Error(`AI request failed (${response.status}): ${details}`);
  }

  return response.json();
}

async function createAnswer(question, documentText, apiKey, baseUrl) {
  const context = truncateText(documentText);
  const payload = {
    model: CHAT_MODEL,
    temperature: 0.3,
    max_tokens: 1000,
    messages: [
      {
        role: "system",
        content:
          "You answer questions about an uploaded document. Use only the provided context. " +
          "Be complete and direct. If the answer is not in the context, say that clearly.",
      },
      {
        role: "user",
        content: `Context:\n${context}\n\nQuestion:\n${question}`,
      },
    ],
  };
  const response = await openaiRequest("/chat/completions", payload, apiKey, baseUrl);
  return response.choices?.[0]?.message?.content || "No answer returned.";
}

function buildInterviewHistory(history = []) {
  if (!Array.isArray(history) || history.length === 0) {
    return "No prior interview turns.";
  }

  return history
    .map(
      (turn, index) =>
        `Turn ${index + 1}\nQuestion: ${turn.question || ""}\nAnswer: ${turn.answer || ""}\n` +
        `Feedback: ${turn.feedback || ""}\nScore: ${turn.score ?? "n/a"}`
    )
    .join("\n\n");
}

async function createStructuredJson(messages, apiKey, baseUrl) {
  const payload = {
    model: CHAT_MODEL,
    temperature: 0.6,
    max_tokens: 1400,
    response_format: { type: "json_object" },
    messages,
  };
  const response = await openaiRequest("/chat/completions", payload, apiKey, baseUrl);
  const content = response.choices?.[0]?.message?.content;

  if (!content) {
    throw new Error("No structured response returned.");
  }

  return JSON.parse(content);
}

async function initializeInterview(documentText, apiKey, baseUrl) {
  return createStructuredJson(
    [
      {
        role: "system",
        content:
          "You are an experienced technical interviewer. The user uploaded a resume. " +
          "Create a short voice interview opening based only on that resume. " +
          "Return JSON with keys: intro, firstQuestion, focusAreas, candidateSnapshot. " +
          "focusAreas must be an array of 3 short strings. candidateSnapshot must be a concise paragraph. " +
          "The firstQuestion should be spoken naturally and be specific to the resume.",
      },
      {
        role: "user",
        content: `Resume text:\n${truncateText(documentText)}`,
      },
    ],
    apiKey,
    baseUrl
  );
}

async function continueInterview(documentText, history, latestAnswer, apiKey, baseUrl) {
  return createStructuredJson(
    [
      {
        role: "system",
        content:
          "You are conducting a resume-based voice interview. " +
          "Use only the provided resume and prior interview turns. " +
          "Return JSON with keys: feedback, score, nextQuestion, shouldEnd, summary. " +
          "score must be an integer from 1 to 10. " +
          "feedback must be 2 or 3 sentences on the latest answer. " +
          "nextQuestion must be a natural follow-up grounded in the resume unless shouldEnd is true. " +
          "shouldEnd should be true after around 4 to 5 turns or if the interview feels complete. " +
          "summary should be one concise sentence about the candidate's current interview performance.",
      },
      {
        role: "user",
        content:
          `Resume text:\n${truncateText(documentText)}\n\n` +
          `Interview history:\n${buildInterviewHistory(history)}\n\n` +
          `Latest answer:\n${latestAnswer}`,
      },
    ],
    apiKey,
    baseUrl
  );
}

export default async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
      },
    });
  }

  if (req.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }

  const apiKey = Netlify.env.get("OPENAI_API_KEY");
  const baseUrl = Netlify.env.get("OPENAI_BASE_URL");
  if (!apiKey || !baseUrl) {
    return Response.json(
      { error: "AI Gateway is not configured. Ensure the site has a production deploy on a credit-based Netlify plan." },
      { status: 500 }
    );
  }

  try {
    const {
      action = "qa",
      documentText,
      question,
      answer,
      history = [],
    } = await req.json();

    if (!documentText?.trim()) {
      return Response.json({ error: "documentText is required" }, { status: 400 });
    }

    if (action === "qa") {
      if (!question?.trim()) {
        return Response.json({ error: "question is required" }, { status: 400 });
      }
      const result = await createAnswer(question, documentText, apiKey, baseUrl);
      return Response.json({ answer: result });
    }

    if (action === "interview_init") {
      const payload = await initializeInterview(documentText, apiKey, baseUrl);
      return Response.json({
        intro: payload.intro || "Let us begin with your background.",
        question: payload.firstQuestion || "Tell me about yourself and how this resume reflects your strengths.",
        focusAreas: Array.isArray(payload.focusAreas) ? payload.focusAreas.slice(0, 3) : [],
        candidateSnapshot: payload.candidateSnapshot || "",
      });
    }

    if (action === "interview_turn") {
      if (!answer?.trim()) {
        return Response.json({ error: "answer is required" }, { status: 400 });
      }

      const payload = await continueInterview(documentText, history, answer, apiKey, baseUrl);
      return Response.json({
        feedback: payload.feedback || "Your answer was clear but could use more specifics.",
        score: Number.isFinite(payload.score) ? payload.score : 7,
        question: payload.nextQuestion || "",
        shouldEnd: Boolean(payload.shouldEnd),
        summary: payload.summary || "",
      });
    }

    return Response.json({ error: "Unsupported action" }, { status: 400 });
  } catch (error) {
    return Response.json({ error: error.message || "Unexpected server error" }, { status: 500 });
  }
};

export const config = {
  path: "/api/chat",
};
