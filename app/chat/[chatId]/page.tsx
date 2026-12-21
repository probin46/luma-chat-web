import ChatWorkspace from "@/components/ChatWorkspace";
export default async function ChatPage({params}:{params:Promise<{chatId:string}>}){const {chatId}=await params;return <ChatWorkspace chatId={chatId}/>}
