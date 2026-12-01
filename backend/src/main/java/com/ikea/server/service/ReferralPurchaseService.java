package com.ikea.server.service;

import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.ikea.server.constant.OrderStatus;
import com.ikea.server.entity.Order;
import com.ikea.server.entity.PointLog;
import com.ikea.server.mapper.MemberAccountMapper;
import com.ikea.server.mapper.OrderMapper;
import com.ikea.server.mapper.PointLogMapper;
import com.ikea.server.mapper.ReferralOrderRewardMapper;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/** Credits a referred order once it is both paid and completed. The ledger and points update share one transaction. */
@Service
public class ReferralPurchaseService {

  private static final Logger log = LoggerFactory.getLogger(ReferralPurchaseService.class);
  private final OrderMapper orderMapper;
  private final ReferralOrderRewardMapper rewardMapper;
  private final MemberAccountMapper accountMapper;
  private final PointLogMapper pointLogMapper;
  private final TransactionTemplate transactionTemplate;

  public ReferralPurchaseService(
      OrderMapper orderMapper,
      ReferralOrderRewardMapper rewardMapper,
      MemberAccountMapper accountMapper,
      PointLogMapper pointLogMapper,
      PlatformTransactionManager transactionManager) {
    this.orderMapper = orderMapper;
    this.rewardMapper = rewardMapper;
    this.accountMapper = accountMapper;
    this.pointLogMapper = pointLogMapper;
    this.transactionTemplate = new TransactionTemplate(transactionManager);
  }

  /** OMS callback and polling may complete orders independently; scan both paths with an idempotent ledger. */
  @Scheduled(initialDelay = 10000, fixedDelay = 10000)
  public void settleCompletedOrders() {
    List<String> orderNos = orderMapper.pendingReferralRewards();
    for (String orderNo : orderNos) {
      try {
        transactionTemplate.executeWithoutResult(ignored -> awardOne(orderNo));
      } catch (RuntimeException ex) {
        log.error("推荐订单积分发放失败 orderNo={}", orderNo, ex);
      }
    }
  }

  private void awardOne(String orderNo) {
    Order order = orderMapper.selectOne(
        Wrappers.lambdaQuery(Order.class).eq(Order::getOrderNo, orderNo));
    if (order == null
        || order.getStatus() == null
        || order.getStatus() != OrderStatus.COMPLETED.code()
        || order.getPaidAt() == null
        || order.getReferralInviterId() == null) {
      return;
    }
    BigDecimal paidProductAmount = order.getTotalAmount()
        .subtract(order.getDeliveryFee())
        .max(BigDecimal.ZERO)
        .setScale(2, RoundingMode.HALF_UP);
    // 100 points = S$1. Five percent of paid merchandise is therefore 5 points per S$1.
    int points = paidProductAmount.multiply(new BigDecimal("5"))
        .setScale(0, RoundingMode.DOWN).intValueExact();
    if (rewardMapper.insertOnce(
            orderNo, order.getReferralInviterId(), order.getUserId(), paidProductAmount, points) != 1) {
      return;
    }
    if (points > 0) {
      accountMapper.creditReferralPoints(order.getReferralInviterId(), points);
      PointLog pointLog = new PointLog();
      pointLog.setUserId(order.getReferralInviterId());
      pointLog.setChangeAmount(points);
      pointLog.setType("referral_order");
      pointLog.setRemark("好友完成订单奖励 " + orderNo);
      pointLogMapper.insert(pointLog);
    }
  }
}
