from app.db import init
from app.services.llm import respond
init()

print(respond("You are a helpful assistant.", "What is the capital of France?"))


# import boto3
# from dotenv import load_dotenv

# load_dotenv(override=True)

# session = boto3.Session(region_name="us-east-1")

# sts = session.client("sts")
# print(sts.get_caller_identity())