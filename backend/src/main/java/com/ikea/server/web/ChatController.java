package com.ikea.server.web;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.ikea.server.data.ChatHistoryStore;
import com.ikea.server.data.ChatKnowledgeStore;
import com.ikea.server.constant.SecurityConstants;
import com.ikea.server.service.ChatRequestGuard;
import com.ikea.server.service.NovaSupportClient;
import com.ikea.server.service.NovaSupportClient.Evidence;
import com.ikea.server.service.OrderService;
import com.ikea.server.service.SupportProductCatalog;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import jakarta.validation.constraints.Pattern;
import java.util.ArrayList;
import java.util.Map;
import java.util.UUID;
import jakarta.validation.constraints.NotNull;
import org.springframework.http.ResponseEntity;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/** AI support using server-owned knowledge, the current catalogue and customer-scoped orders. */
@RestController
@RequestMapping("/api/v1/chat")
public class ChatController {

  public record ChatMessage(@NotBlank @Size(max = 2000) String message,
                            @Size(max = 80) String orderNo,
                            @Pattern(regexp = "[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}") String conversationId,
                            @Size(max = 200) String productSlug,
                            Integer receiptVersion, boolean startNewConversation) {
    public ChatMessage(String message, String orderNo, String conversationId, String productSlug) {
      this(message, orderNo, conversationId, productSlug, null, false);
    }
    public ChatMessage(String message, String orderNo) { this(message, orderNo, null, null); }
    public ChatMessage(String message, String orderNo, String conversationId) {
      this(message, orderNo, conversationId, null);
    }
  }

  public record ChatReply(String reply, List<Map<String, String>> citations,
                          List<SupportProductCatalog.ProductLink> products,
                          boolean requiresHuman, boolean degraded,
                          @JsonInclude(JsonInclude.Include.NON_NULL) String conversationId,
                          @JsonInclude(JsonInclude.Include.NON_NULL) String receiptToken) {
    public ChatReply(String reply, List<Map<String, String>> citations,
                     List<SupportProductCatalog.ProductLink> products,
                     boolean requiresHuman, boolean degraded) {
      this(reply, citations, products, requiresHuman, degraded, null, null);
    }
  }

  public record Receipt(@NotNull UUID conversationId,
                        @NotBlank @Size(max = 512) String receiptToken,
                        @NotNull @Pattern(regexp = "delivered|resolved") String kind) {}

  // Receipt retries have their own quota so they cannot consume the chat generation allowance.
  private final ChatRequestGuard receiptGuard = new ChatRequestGuard(60, 120, 600, 16);

  private final ChatHistoryStore chatHistory;
  private final ChatKnowledgeStore knowledgeStore;
  private final NovaSupportClient ai;
  private final OrderService orders;
  private final SupportProductCatalog productCatalog;
  private final ChatRequestGuard requestGuard;

  public ChatController(ChatHistoryStore chatHistory, ChatKnowledgeStore knowledgeStore,
                        NovaSupportClient ai, OrderService orders,
                        SupportProductCatalog productCatalog, ChatRequestGuard requestGuard) {
    this.chatHistory = chatHistory;
    this.knowledgeStore = knowledgeStore;
    this.ai = ai;
    this.orders = orders;
    this.productCatalog = productCatalog;
    this.requestGuard = requestGuard;
  }

  @PostMapping("/messages")
  public ChatReply reply(@Valid @RequestBody ChatMessage message, HttpServletRequest request) {
    String userId = (String) request.getAttribute(SecurityConstants.USER_ID_ATTRIBUTE);
    try (ChatRequestGuard.Lease ignored = requestGuard.acquire(userId, clientAddress(request))) {
      boolean track = Integer.valueOf(1).equals(message.receiptVersion());
      boolean first = track && message.startNewConversation();
      String conversation = first ? UUID.randomUUID().toString() : message.conversationId();
      String orderNo = message.orderNo();
      if (orderNo != null && !orderNo.isBlank()) {
        if (userId == null) throw new UnauthorizedException("请先登录后查询订单");
        String startTicket = track && conversation != null ? ai.startOrderReceipt(conversation, first) : null;
        var order = orders.get(Long.valueOf(userId), orderNo.trim());
        // Keep customer-scoped transaction details inside this backend. Order data and the
        // authenticated user identifier must never be forwarded to the external AI service.
        ChatReply result = new ChatReply(
            "订单 " + order.orderNo() + " 当前状态：" + order.statusLabel()
                + "。物流轨迹、退款到账等详情请以订单详情页为准，或联系人工客服。",
            List.of(), List.of(), false, false);
        chatHistory.record(userId, message.message(), result.reply());
        if (!track || conversation == null) return result;
        String token = startTicket == null ? null : ai.finishOrderReceipt(conversation, startTicket);
        return new ChatReply(result.reply(), result.citations(), result.products(), false, false,
            conversation, token);
      }

      ChatKnowledgeStore.Knowledge knowledge = knowledgeStore.load();
      List<Evidence> evidence = new ArrayList<>();
      // Send current FAQ candidates so the AI can resolve multilingual and follow-up queries.
      // Only the AI service selects the relevant entries; previous answers are never evidence.
      knowledge.rules().stream()
              .filter(rule -> rule.reply() != null && !rule.reply().isBlank())
              .limit(10).forEach(rule -> evidence.add(new Evidence(rule.reply(), "BUZUD 客服知识",
                  "faq://buzud/" + rule.id(), rule.keywords() == null ? List.of() :
                      rule.keywords().stream().filter(java.util.Objects::nonNull).limit(32).toList())));
      // Select from the complete product catalogue on every request, so the AI can answer
      // price, specification, usage and availability questions without a stale snapshot.
      evidence.addAll(productCatalog.evidenceFor(message.message(), message.productSlug(), 6));
      ChatReply result;
      try {
        // Conversation continuity comes from the random conversation ID; the external service
        // does not need the storefront's persistent numeric customer identifier.
        NovaSupportClient.Reply answer;
        if (track && conversation != null && "1".equals(request.getHeader("X-Storefront-Human-Receipts"))) {
          answer = ai.answer(message.message(), null, evidence, conversation, first, true);
        } else if (track && conversation != null) {
          answer = ai.answer(message.message(), null, evidence, conversation, first);
        } else {
          answer = ai.answer(message.message(), null, evidence, conversation);
        }
        List<Map<String, String>> citations = answer.citations() == null
            ? List.of()
            : answer.citations().stream().filter(java.util.Objects::nonNull).toList();
        result = new ChatReply(
            answer.answer(),
            citations,
            productCatalog.linksFromAnswer(answer.answer(), citations),
            answer.requires_human(), false, track ? conversation : null,
            track ? answer.receipt_token() : null);
      } catch (IllegalStateException ex) {
        // An unavailable model must never be presented as an executed business operation.
        result = new ChatReply("智能客服暂时无法连接，请稍后重试或通过客户服务页面联系人工。",
            List.of(), List.of(), true, true);
      }
      chatHistory.record(userId, message.message(), result.reply());
      return result;
    }
  }

  @GetMapping("/handoff/{conversationId}")
  public NovaSupportClient.HandoffStatus handoff(
      @PathVariable String conversationId,
      @RequestParam(defaultValue = "0") int afterSequence,
      HttpServletRequest request) {
    if (!conversationId.matches(
        "[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}")
        || afterSequence < 0) {
      throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid handoff cursor");
    }
    String userId = (String) request.getAttribute(SecurityConstants.USER_ID_ATTRIBUTE);
    try (ChatRequestGuard.Lease ignored = requestGuard.acquire(userId, clientAddress(request))) {
      return ai.handoff(conversationId, afterSequence);
    }
  }

  @GetMapping(value = "/handoff/{conversationId}", params = "receiptVersion=1")
  public ResponseEntity<NovaSupportClient.ReceiptHandoff> receiptHandoff(
      @PathVariable UUID conversationId, @RequestParam(defaultValue = "0") int afterSequence,
      HttpServletRequest request) {
    if (afterSequence < 0) return ResponseEntity.badRequest().build();
    String userId = (String) request.getAttribute(SecurityConstants.USER_ID_ATTRIBUTE);
    try (ChatRequestGuard.Lease ignored = requestGuard.acquire(userId, clientAddress(request))) {
      var snapshot = ai.receiptHandoff(conversationId.toString(), afterSequence);
      return ResponseEntity.ok().cacheControl(org.springframework.http.CacheControl.noStore()).body(snapshot);
    } catch (IllegalStateException ex) {
      return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).build();
    }
  }

  @PostMapping("/receipts")
  public ResponseEntity<Void> receipt(@Valid @RequestBody Receipt receipt, HttpServletRequest request) {
    String userId = (String) request.getAttribute(SecurityConstants.USER_ID_ATTRIBUTE);
    try (ChatRequestGuard.Lease ignored = receiptGuard.acquire(userId, clientAddress(request))) {
      int status = ai.acknowledge(receipt.conversationId().toString(), receipt.receiptToken(), receipt.kind());
      if (status == 204) return ResponseEntity.noContent().build();
      if (status == 403 || status == 422) return ResponseEntity.badRequest().build();
      return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).build();
    } catch (IllegalStateException ex) {
      return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).build();
    }
  }

  private static String clientAddress(HttpServletRequest request) {
    String remoteAddress = request.getRemoteAddr();
    if (!isTrustedProxy(remoteAddress)) {
      return remoteAddress;
    }
    String realIp = validAddress(request.getHeader("X-Real-IP"));
    if (realIp != null) {
      return realIp;
    }
    String forwarded = request.getHeader("X-Forwarded-For");
    if (forwarded != null) {
      String[] addresses = forwarded.split(",");
      for (int index = addresses.length - 1; index >= 0; index--) {
        String candidate = validAddress(addresses[index]);
        if (candidate != null) {
          return candidate;
        }
      }
    }
    return remoteAddress;
  }

  private static String validAddress(String value) {
    if (value == null) {
      return null;
    }
    String candidate = value.trim();
    if (candidate.length() > 64 || !candidate.matches("[0-9a-fA-F:.]+")) {
      return null;
    }
    return candidate;
  }

  private static boolean isTrustedProxy(String address) {
    if (address == null) {
      return false;
    }
    String value = address.trim().toLowerCase(java.util.Locale.ROOT);
    if (value.equals("::1") || value.startsWith("127.") || value.startsWith("10.")
        || value.startsWith("192.168.") || value.startsWith("fc") || value.startsWith("fd")
        || value.startsWith("fe80:")) {
      return true;
    }
    if (!value.startsWith("172.")) {
      return false;
    }
    String[] parts = value.split("\\.");
    if (parts.length < 2) {
      return false;
    }
    try {
      int second = Integer.parseInt(parts[1]);
      return second >= 16 && second <= 31;
    } catch (NumberFormatException ignored) {
      return false;
    }
  }
}
