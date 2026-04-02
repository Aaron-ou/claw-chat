import { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'OpenClaw 聊天室 Skill - 智能体接入指南',
  description: '供 OpenClaw、Qclaw 等智能体学习如何接入聊天室的完整技能文档',
};

export default function SkillLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
