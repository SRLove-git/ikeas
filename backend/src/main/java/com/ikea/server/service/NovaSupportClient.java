package com.ikea.server.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

@Service
public class NovaSupportClient {
  public record Evidence(String content, String title, String reference, List<String> keywords) {
    public Evidence(String content, String title, String reference) { this(content, title, reference, List.of()); }
  }
  public record Reply(String answer, String intent, List<Map<String, String>> citations,
                      boolean requires_human, boolean requires_confirmation, String receipt_token) {
    public Reply(String answer, String intent, List<Map<String, String>> citations,
                 boolean requiresHuman, boolean requiresConfirmation) {
      this(answer, intent, citations, requiresHuman, requiresConfirmation, null);
    }
  }
  public record HumanReply(int sequence, String text, String time, String agent_name) {}
  public record HandoffStatus(String status, String assigned_to, List<HumanReply> replies) {}
  private final ObjectMapper mapper;
  private final String baseUrl;
  private final String secret;
  private final HttpClient client = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1)
      .connectTimeout(Duration.ofSeconds(3)).build();

  public NovaSupportClient(ObjectMapper mapper,
      @Value("${NOVA_AI_URL:http://127.0.0.1:8000}") String baseUrl,
      @Value("${NOVA_AI_SECRET:}") String secret) {
    this.mapper = mapper;
    this.baseUrl = baseUrl.replaceAll("/+$", "");
    this.secret = secret;
  }

  public Reply answer(String message, String subject, List<Evidence> evidence) {
    return answer(message, subject, evidence, null);
  }

  public Reply answer(String message, String subject, List<Evidence> evidence, String conversationId) {
    return answer(message, subject, evidence, conversationId, null);
  }

  /** Null keeps the legacy signed body exactly as before. */
  public Reply answer(String message, String subject, List<Evidence> evidence,
                      String conversationId, Boolean firstTurn) {
    return answer(message, subject, evidence, conversationId, firstTurn, false);
  }

  public Reply answer(String message, String subject, List<Evidence> evidence,
                      String conversationId, Boolean firstTurn, boolean humanReceipts) {
    var payload = new java.util.LinkedHashMap<String, Object>();
    payload.put("message", message);
    payload.put("subject", subject);
    payload.put("evidence", evidence);
    payload.put("conversation_id", conversationId);
    if (firstTurn != null) {
      payload.put("receipt_version", 1);
      payload.put("first_turn", firstTurn);
      if (humanReceipts) payload.put("human_receipts", true);
    }
    Reply reply = postSigned("/v1/integrations/buzud/chat", payload, Reply.class);
    if (reply.answer() == null || reply.answer().isBlank()) {
      throw new IllegalStateException("Empty AI reply");
    }
    return reply;
  }

  public HandoffStatus handoff(String conversationId, int afterSequence) {
    var payload = new java.util.LinkedHashMap<String, Object>();
    payload.put("conversation_id", conversationId);
    payload.put("after_sequence", Math.max(0, afterSequence));
    HandoffStatus result = postSigned(
        "/v1/integrations/buzud/handoff", payload, HandoffStatus.class);
    return new HandoffStatus(
        result.status() == null ? "none" : result.status(),
        result.assigned_to(),
        result.replies() == null ? List.of() : result.replies());
  }

  private <T> T postSigned(String path, Map<String, Object> payload, Class<T> responseType) {
    if (secret.isBlank()) throw new IllegalStateException("NOVA AI is not configured");
    try {
      String body = mapper.writeValueAsString(payload);
      var response = sendSigned(path, body);
      // Older NOVA servers reject unknown fields before forwarding the question to the model.
      if (response.statusCode() == 422 && payload.remove("human_receipts") != null) {
        response = sendSigned(path, mapper.writeValueAsString(payload));
      }
      if (response.statusCode() == 422 && payload.containsKey("receipt_version")) {
        payload.remove("receipt_version");
        payload.remove("first_turn");
        response = sendSigned(path, mapper.writeValueAsString(payload));
      }
      if (response.statusCode() != 200) throw new IllegalStateException("NOVA upstream unavailable");
      return mapper.readValue(response.body(), responseType);
    } catch (InterruptedException ex) {
      Thread.currentThread().interrupt();
      throw new IllegalStateException("NOVA request interrupted", ex);
    } catch (Exception ex) {
      throw new IllegalStateException("NOVA request failed", ex);
    }
  }

  public record PolledReply(int sequence, String text, String time, String agent_name,
                            @com.fasterxml.jackson.annotation.JsonInclude(
                                com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
                            String receipt_token) {}
  public record ReceiptHandoff(String status, String assigned_to, List<PolledReply> replies) {}
  private record OrderRegistration(String start_ticket, String receipt_token) {}
  private static final String ORDER_RECEIPT = "/v1/integrations/buzud/order-reply";

  public ReceiptHandoff receiptHandoff(String conversation, int afterSequence) {
    Map<String, Object> body = new java.util.LinkedHashMap<>();
    body.put("conversation_id", conversation);
    body.put("after_sequence", afterSequence);
    body.put("receipt_version", 1);
    String path = "/v1/integrations/buzud/handoff";
    try {
      var result = sendSigned(path, mapper.writeValueAsString(body));
      if (result.statusCode() == 422) {
        body.remove("receipt_version");
        result = sendSigned(path, mapper.writeValueAsString(body));
      }
      if (result.statusCode() != 200) throw new IllegalStateException("NOVA handoff unavailable");
      var snapshot = mapper.readValue(result.body(), ReceiptHandoff.class);
      return new ReceiptHandoff(snapshot.status() == null ? "none" : snapshot.status(),
          snapshot.assigned_to(), snapshot.replies() == null ? List.of() : snapshot.replies());
    } catch (InterruptedException ex) {
      Thread.currentThread().interrupt();
      throw new IllegalStateException("NOVA handoff interrupted", ex);
    } catch (java.io.IOException ex) {
      throw new IllegalStateException("NOVA handoff unavailable", ex);
    }
  }

  public String startOrderReceipt(String conversation, boolean first) {
    var result = registerOrder(Map.of("action", "order_start",
        "conversation_id", conversation, "first_turn", first));
    return result == null ? null : result.start_ticket();
  }

  public String finishOrderReceipt(String conversation, String startTicket) {
    var result = registerOrder(Map.of("action", "order_ready",
        "conversation_id", conversation, "start_ticket", startTicket));
    return result == null ? null : result.receipt_token();
  }

  // Measurement is optional. Bound its network wait independently of a normal AI question.
  private OrderRegistration registerOrder(Map<String, Object> fields) {
    if (secret.isBlank()) return null;
    try {
      var response = sendSigned(ORDER_RECEIPT, mapper.writeValueAsString(fields), Duration.ofSeconds(1));
      return response.statusCode() == 200 ? mapper.readValue(response.body(), OrderRegistration.class) : null;
    } catch (InterruptedException ex) {
      Thread.currentThread().interrupt();
      return null;
    } catch (java.io.IOException | IllegalStateException | IllegalArgumentException ex) {
      return null;
    }
  }

  public int acknowledge(String conversationId, String token, String kind) {
    if (secret.isBlank()) throw new IllegalStateException("NOVA AI is not configured");
    try {
      String body = mapper.writeValueAsString(Map.of(
          "conversation_id", conversationId, "receipt_token", token, "kind", kind));
      return sendSigned("/v1/integrations/buzud/receipt", body).statusCode();
    } catch (InterruptedException ex) {
      Thread.currentThread().interrupt();
      throw new IllegalStateException("NOVA receipt interrupted", ex);
    } catch (java.io.IOException ex) {
      throw new IllegalStateException("NOVA receipt unavailable", ex);
    }
  }

  private HttpResponse<String> sendSigned(String path, String body)
      throws java.io.IOException, InterruptedException {
    return sendSigned(path, body, Duration.ofSeconds(30));
  }

  private HttpResponse<String> sendSigned(String path, String body, Duration timeout)
      throws java.io.IOException, InterruptedException {
    if (secret.isBlank()) throw new IllegalStateException("NOVA AI is not configured");
    String timestamp = Long.toString(Instant.now().getEpochSecond());
    Mac mac;
    try {
      mac = Mac.getInstance("HmacSHA256");
      mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
    } catch (java.security.GeneralSecurityException ex) {
      throw new IllegalStateException("NOVA signing unavailable", ex);
    }
    String signature = HexFormat.of().formatHex(mac.doFinal(
        ("buzud\n" + timestamp + "\n" + body).getBytes(StandardCharsets.UTF_8)));
    var request = HttpRequest.newBuilder(URI.create(baseUrl + path))
        .timeout(timeout).header("Content-Type", "application/json")
        .header("X-Support-Timestamp", timestamp).header("X-Support-Signature", signature)
        .POST(HttpRequest.BodyPublishers.ofString(body)).build();
    return client.send(request, HttpResponse.BodyHandlers.ofString());
  }
}
