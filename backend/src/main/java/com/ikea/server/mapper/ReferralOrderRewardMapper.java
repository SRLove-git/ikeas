package com.ikea.server.mapper;

import java.math.BigDecimal;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

@Mapper
public interface ReferralOrderRewardMapper {

  @Insert("""
      INSERT INTO referral_order_reward
        (order_no, inviter_id, invitee_id, paid_product_amount, earned_points)
      VALUES (#{orderNo}, #{inviterId}, #{inviteeId}, #{paidProductAmount}, #{earnedPoints})
      ON CONFLICT (order_no) DO NOTHING
      """)
  int insertOnce(
      @Param("orderNo") String orderNo,
      @Param("inviterId") Long inviterId,
      @Param("inviteeId") Long inviteeId,
      @Param("paidProductAmount") BigDecimal paidProductAmount,
      @Param("earnedPoints") int earnedPoints);

  @Select("SELECT COUNT(*) FROM referral_order_reward WHERE inviter_id = #{inviterId}")
  int countOrders(@Param("inviterId") Long inviterId);

  @Select("SELECT COALESCE(SUM(earned_points), 0) FROM referral_order_reward WHERE inviter_id = #{inviterId}")
  int totalPoints(@Param("inviterId") Long inviterId);
}
