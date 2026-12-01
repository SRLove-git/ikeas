package com.ikea.server.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.ikea.server.entity.Order;
import java.util.List;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Select;

@Mapper
public interface OrderMapper extends BaseMapper<Order> {

  @Select("""
      SELECT o.order_no FROM orders o
      WHERE o.status = 4 AND o.paid_at IS NOT NULL AND o.referral_inviter_id IS NOT NULL
        AND o.deleted = 0
        AND NOT EXISTS (SELECT 1 FROM referral_order_reward r WHERE r.order_no = o.order_no)
      ORDER BY o.updated_at LIMIT 100
      """)
  List<String> pendingReferralRewards();
}
